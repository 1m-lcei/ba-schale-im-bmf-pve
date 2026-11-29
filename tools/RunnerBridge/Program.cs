using System.Runtime.InteropServices.JavaScript;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Logging.Abstractions;
using SchaleImRunner.Execution;
using SchaleImRunner.Inference;
using SchaleImRunner.Model;
using SchaleImRunner.Policies;

public static partial class Program
{
    private static readonly Dictionary<string, CompiledSampler> Samplers = new();
    private static readonly ObservationBroker Broker = new(
        new ObservationKernel(),
        NullLogger<ObservationBroker>.Instance,
        TimeProvider.System,
        new ObservationBrokerOptions { Workers = 1 }
    );
    private static readonly Dictionary<string, PolicyEvaluator> Evaluators = new();

    public static void Main() { }

    [JSExport]
    public static async Task<string> Request(string op, string json)
    {
        var request =
            JsonSerializer.Deserialize(json, BridgeJsonContext.Default.RequestData)
            ?? throw new ArgumentException("Missing request.");
        if (request.PresetId is not ("PS09" or "PS11" or "PS17" or "PS18" or "PS20"))
            throw new ArgumentException("Unsupported preset.");
        var preset = Presets.Get(Encoding.UTF8.GetBytes(request.PresetId));
        if (op == "sample")
        {
            if (!Samplers.TryGetValue(request.PresetId, out var sampler))
                Samplers.Add(request.PresetId, sampler = new CompiledSampler(preset));
            return JsonSerializer.Serialize(
                sampler.Sample().Select(ToItem).ToArray(),
                BridgeJsonContext.Default.ItemDataArray
            );
        }
        var state = MakeState(
            preset,
            request.State ?? throw new ArgumentException("Missing state.")
        );
        if (op != "recommend")
            throw new ArgumentException("Unknown operation.");
        try
        {
            if (state.IsComplete || state.KnownUnopened != 0)
            {
                using var lease = await Broker.RequestParentAsync(state);
                if (lease.Parent.Total == 0)
                    return Result(null, false);
            }
            if (state.IsComplete)
                return Result(null, true);
            var strategy = request.PresetId switch
            {
                "PS09" or "PS11" or "PS17" or "PS18" => StrategyId.L08,
                "PS20" => StrategyId.G10,
                _ => throw new ArgumentException("Unsupported preset."),
            };
            if (!Evaluators.TryGetValue(request.PresetId, out var evaluator))
                Evaluators.Add(request.PresetId, evaluator = CreateEvaluator(preset, request.PresetId, strategy));
            var plan = Policy.Prepare(state, PolicyMemory.Create(strategy, state.Generation));
            var proposal = Policy.Finish(plan, await evaluator.EvaluateAsync(plan));
            return Result(proposal.Cell, true);
        }
        catch (InconsistentPublicStateException)
        {
            return Result(null, false);
        }
    }

    private static PolicyEvaluator CreateEvaluator(Preset preset, string presetId, StrategyId strategy)
    {
        var book = OpeningBook.Load(
            Path.Combine(AppContext.BaseDirectory, "opening-books", $"{presetId}-{strategy}-d4.book.json")
        );
        if (!book.Preset.ValueEquals(preset) || book.Strategy != strategy)
            throw new InvalidDataException("Opening book does not match the selected preset and strategy.");
        return new PolicyEvaluator(preset, Broker, new OpeningBookCatalog(book));
    }

    private static string Result(int? cell, bool valid) =>
        JsonSerializer.Serialize(
            new Recommendation(cell, valid),
            BridgeJsonContext.Default.Recommendation
        );

    private static PublicState MakeState(Preset preset, StateData state)
    {
        static ulong Mask(int[] cells)
        {
            ulong result = 0;
            foreach (int cell in cells)
            {
                ulong bit = Cells.Bit(cell);
                if ((result & bit) != 0)
                    throw new ArgumentException("Duplicate cell.");
                result |= bit;
            }
            return result;
        }
        return new PublicState(
            preset,
            Mask(state.Opened),
            state.Items.Select(item => new Placement(item.Kind, Mask(item.Cells))).ToArray()
        );
    }

    private static ItemData ToItem(Placement placement)
    {
        var cells = new List<int>();
        foreach (int cell in Cells.Indices(placement.Mask))
            cells.Add(cell);
        return new ItemData(placement.Kind, cells.ToArray());
    }

    public sealed record RequestData(string PresetId, StateData? State);

    public sealed record Recommendation(int? Cell, bool Valid);

    public sealed record StateData(int[] Opened, ItemData[] Items);

    public sealed record ItemData(int Kind, int[] Cells);
}

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web)]
[JsonSerializable(typeof(Program.RequestData))]
[JsonSerializable(typeof(Program.ItemData[]))]
[JsonSerializable(typeof(Program.Recommendation))]
internal partial class BridgeJsonContext : JsonSerializerContext { }

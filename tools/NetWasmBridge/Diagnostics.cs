using System.Runtime.InteropServices.JavaScript;
using System.Text;
using SchaleImRunner.Model;
using SchaleImRunner.Execution;
using SchaleImRunner.Inference;
using Microsoft.Extensions.Logging.Abstractions;
using SchaleImRunner.Policies;

public static partial class Diagnostics
{
    [JSExport]
    public static string BaseDirectory() => AppContext.BaseDirectory;

    [JSExport]
    public static string ReadBook(string path)
    {
        try { var book = OpeningBook.Load(path); return $"ok: {book.Strategy}"; }
        catch (Exception error) { return error.ToString(); }
    }

    [JSExport]
    public static async Task<string> CheckScheduler()
    {
        try
        {
            var scheduler = new CpuScheduler(workers: 1);
            var value = await scheduler.RunAsync((_, _) => 42);
            return $"ok: {value}";
        }
        catch (Exception error) { return error.ToString(); }
    }

    [JSExport]
    public static async Task<string> CheckParent()
    {
        try
        {
            var preset = Presets.Get(Encoding.UTF8.GetBytes("PS09"));
            var state = new PublicState(preset, Cells.Bit(0), []);
            var broker = new ObservationBroker(new ObservationKernel(), NullLogger<ObservationBroker>.Instance, TimeProvider.System, new ObservationBrokerOptions { Workers = 1 });
            using var lease = await broker.RequestParentAsync(state);
            return $"ok: {lease.Parent.Total}";
        }
        catch (Exception error) { return error.ToString(); }
    }

    [JSExport]
    public static string CheckStack()
    {
        Poison();
        Span<int> values = stackalloc int[45];
        int nonzero = 0;
        foreach (int value in values) if (value != 0) nonzero++;
        return $"nonzero: {nonzero}; first: {values[0]}";
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    private static void Poison()
    {
        Span<int> values = stackalloc int[512];
        values.Fill(-1);
    }

    [JSExport]
    public static string CheckBook(string path)
    {
        try
        {
            var preset = Presets.Get(Encoding.UTF8.GetBytes("PS09"));
            var state = new PublicState(preset, Cells.Bit(0), []);
            var book = OpeningBook.Load(path);
            var plan = Policy.Prepare(state, PolicyMemory.Create(StrategyId.L08, state.Generation));
            return book.TryGet(plan.State, out var move) ? $"found: {move.Cell}" : "missing";
        }
        catch (Exception error) { return error.ToString(); }
    }
}

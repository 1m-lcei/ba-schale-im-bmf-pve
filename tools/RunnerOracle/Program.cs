using System.Numerics;
using System.Text;
using System.Text.Json;
using SchaleImRunner.Inference;
using SchaleImRunner.Model;

internal static class Oracle
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web);

    private static async Task Main(string[] args)
    {
        string destination = Path.GetFullPath(args[0]);
        string temporary = Path.Join(Path.GetDirectoryName(destination), $".runner-oracle-{Guid.NewGuid():N}.tmp");
        var stream = File.Open(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        try
        {
            await using (stream)
            await using (var output = new StreamWriter(stream, new UTF8Encoding(false)) { NewLine = "\n" })
                await Generate(output);
            File.Move(temporary, destination, overwrite: true);
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    private static async Task Generate(StreamWriter output)
    {
        foreach (var id in new[] { "PS09", "PS11", "PS17", "PS20", "PS18" })
        {
            var preset = Presets.Get(Encoding.UTF8.GetBytes(id));
            if (id != "PS20")
            {
                using var arena = new WorkerArena();
                var eligibility = ObservationKernel.AnalyzeEligibility(
                    new PublicState(preset),
                    arena
                );
                Console.WriteLine(
                    $"{id} initial mixed={!eligibility.IsExact} total={eligibility.Parent.Total}"
                );
            }
            var sampler = new CompiledSampler(preset);
            var board = sampler.Unrank(0);
            if (id == "PS20")
            {
                var first = board[0];
                var firstCells = new List<int>();
                foreach (int cell in Cells.Indices(first.Mask))
                    firstCells.Add(cell);
                var impossibleOpened = Enumerable
                    .Range(0, Cells.Count)
                    .Where(cell => cell != firstCells[^1])
                    .ToList();
                var impossibleItems = new List<Program.ItemData>
                {
                    new(first.Kind, firstCells.ToArray()),
                };
                var invalid = await Add(id, impossibleOpened, impossibleItems);
                if (invalid.Valid || invalid.Cell is not null)
                    throw new InvalidOperationException("Impossible recovery accepted.");
            }
            await Add(id, [0], []);
            var initial = await Add(id, [], []);
            await Play(id, board, initial);

            var rowOrder = Enumerable.Range(0, Cells.Count).Reverse().ToArray();
            var columnOrder = Enumerable.Range(0, Cells.Count)
                .OrderBy(cell => cell % Cells.Columns)
                .ToArray();
            foreach (var (rank, order) in new[]
            {
                (sampler.Total / 3, rowOrder),
                (sampler.Total - sampler.Total / 5, columnOrder),
            })
                await Play(id, sampler.Unrank(rank), initial, order);
        }

        async Task Play(
            string id,
            Placement[] board,
            Program.Recommendation next,
            int[]? order = null
        )
        {
            var opened = new List<int>();
            var items = new List<Program.ItemData>();
            ulong occupied = board.Aggregate(0UL, (mask, item) => mask | item.Mask);

            async Task Open(int cell)
            {
                if (opened.Contains(cell))
                    throw new InvalidOperationException("Cell opened twice.");
                opened.Add(cell);
                foreach (var item in board)
                {
                    if (
                        (item.Mask & Cells.Bit(cell)) == 0
                        || items.Any(x => x.Kind == item.Kind && x.Cells.Contains(cell))
                    )
                        continue;
                    var cells = new List<int>();
                    foreach (int itemCell in Cells.Indices(item.Mask))
                        cells.Add(itemCell);
                    items.Add(new Program.ItemData(item.Kind, cells.ToArray()));
                    break;
                }
                next = await Add(id, opened, items);
                if (!next.Valid)
                    throw new InvalidOperationException("Valid board rejected.");
            }

            if (order is not null)
            {
                // Miss, reveal part of an item, then defer recovery with another miss.
                ulong partial = board
                    .Where(item => BitOperations.PopCount(item.Mask) > 1)
                    .Aggregate(0UL, (mask, item) => mask | item.Mask);
                ulong empty = Cells.All & ~occupied;
                foreach (ulong candidates in new[] { empty, partial, empty })
                    await Open(
                        order.First(cell =>
                            (candidates & Cells.Bit(cell)) != 0
                            && !opened.Contains(cell)
                            && cell != next.Cell
                        )
                    );
            }

            while (next.Cell is int cell)
                await Open(cell);
            ulong revealed = opened.Aggregate(0UL, (mask, point) => mask | Cells.Bit(point));
            if ((occupied & ~revealed) != 0)
                throw new InvalidOperationException("Game failed to complete.");
            Console.WriteLine(id + " completed in " + opened.Count + " moves");
        }

        async Task<Program.Recommendation> Add(
            string id,
            List<int> opened,
            List<Program.ItemData> items
        )
        {
            const string op = "recommend";
            var request = new { presetId = id, state = new { opened, items } };
            string json = JsonSerializer.Serialize(request, Options);
            var expected = JsonSerializer.Deserialize<Program.Recommendation>(
                await Program.Request(op, json), Options
            )!;
            await output.WriteLineAsync(
                JsonSerializer.Serialize(
                    new
                    {
                        op,
                        request,
                        expected,
                    },
                    Options
                )
            );
            return expected;
        }
    }
}

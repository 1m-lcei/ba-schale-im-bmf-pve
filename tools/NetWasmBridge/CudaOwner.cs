using Microsoft.Extensions.Logging;
using SchaleImRunner.Execution;
using SchaleImRunner.Inference;
using SchaleImRunner.Model;

namespace SchaleImRunner.Cuda;

// CUDA is unavailable in the browser; the unchanged CPU broker never constructs this backend.
public readonly record struct CudaOwnerSnapshot(
    long Executions, long MixedExecutions, long CpuSelections, long Uploads, long Evictions,
    long CapacityRejections, long UnsupportedRequests, long UnavailableRequests, long DeviceBytes,
    long PeakDeviceBytes, int ResidentRoots, int CatalogBuilds, long HostReservedBytes, bool Faulted
);

public sealed class CudaOwner : IObservationBackend
{
    public CudaOwner(RunResources resources, CpuScheduler scheduler, ILogger logger, TimeProvider timeProvider) =>
        throw new PlatformNotSupportedException("CUDA is unavailable in the NetWasm browser trial.");
    public static bool Supports(PublicState state) => throw new PlatformNotSupportedException();
    public CudaOwnerSnapshot Snapshot => throw new PlatformNotSupportedException();
    public Task<ObservationBundle?> TryEvaluateAsync(PublicState state, CancellationToken cancellationToken = default) =>
        throw new PlatformNotSupportedException();
    public ValueTask DisposeAsync() => throw new PlatformNotSupportedException();
}

using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace {{NAMESPACE}};

/// <summary>Settings for <see cref="RetryHandler"/>.</summary>
public sealed class RetryOptions
{
    /// <summary>Retries after the first attempt. 0 disables retrying.</summary>
    public int MaxRetries { get; set; } = {{MAX_RETRIES}};

    /// <summary>Base delay of the exponential backoff.</summary>
    public TimeSpan BaseDelay { get; set; } = TimeSpan.FromMilliseconds({{BASE_DELAY_MS}});

    /// <summary>Upper bound for a single wait (also caps Retry-After).</summary>
    public TimeSpan MaxDelay { get; set; } = TimeSpan.FromSeconds({{MAX_DELAY_SECONDS}});

    /// <summary>Retry POST/PATCH too. Only enable when the server deduplicates requests.</summary>
    public bool RetryNonIdempotent { get; set; }

    /// <summary>Status codes treated as transient.</summary>
    public ISet<HttpStatusCode> TransientStatusCodes { get; } = new HashSet<HttpStatusCode>
    {
        HttpStatusCode.RequestTimeout,
        HttpStatusCode.TooManyRequests,
        HttpStatusCode.InternalServerError,
        HttpStatusCode.BadGateway,
        HttpStatusCode.ServiceUnavailable,
        HttpStatusCode.GatewayTimeout,
    };
}

/// <summary>
/// Retries transient HTTP failures with exponential backoff, full jitter and Retry-After support.
/// </summary>
public sealed class RetryHandler(RetryOptions options, ILogger<RetryHandler> logger) : DelegatingHandler
{
    private static readonly HashSet<HttpMethod> IdempotentMethods =
    [
        HttpMethod.Get, HttpMethod.Head, HttpMethod.Options, HttpMethod.Put, HttpMethod.Delete, HttpMethod.Trace,
    ];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var canRetry = options.MaxRetries > 0 && (options.RetryNonIdempotent || IdempotentMethods.Contains(request.Method));

        for (var attempt = 0; ; attempt++)
        {
            HttpResponseMessage? response = null;
            string reason;
            try
            {
                response = await base.SendAsync(request, cancellationToken).ConfigureAwait(false);
                if (!canRetry || attempt >= options.MaxRetries || !options.TransientStatusCodes.Contains(response.StatusCode))
                {
                    return response;
                }
                reason = $"HTTP {(int)response.StatusCode}";
            }
            catch (HttpRequestException ex) when (canRetry && attempt < options.MaxRetries)
            {
                reason = ex.Message;
            }
            catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested && canRetry && attempt < options.MaxRetries)
            {
                // HttpClient.Timeout elapsed (the caller did not cancel).
                reason = "timeout";
            }

            var delay = ComputeDelay(attempt, response);
            logger.LogWarning(
                "Retrying {Method} {Uri} in {DelayMs} ms (attempt {Attempt}/{MaxRetries}, reason: {Reason})",
                request.Method, request.RequestUri, (int)delay.TotalMilliseconds, attempt + 1, options.MaxRetries, reason);

            response?.Dispose();
            await Task.Delay(delay, cancellationToken).ConfigureAwait(false);
        }
    }

    private TimeSpan ComputeDelay(int attempt, HttpResponseMessage? response)
    {
        var retryAfter = response?.Headers.RetryAfter;
        if (retryAfter is not null)
        {
            var fromHeader = retryAfter.Delta
                ?? (retryAfter.Date is { } date ? date - DateTimeOffset.UtcNow : (TimeSpan?)null);
            if (fromHeader is { } wait && wait > TimeSpan.Zero)
            {
                return wait < options.MaxDelay ? wait : options.MaxDelay;
            }
        }

        // Full jitter: random(0, min(max, base * 2^attempt)).
        var exponentialMs = options.BaseDelay.TotalMilliseconds * Math.Pow(2, attempt);
        var capMs = Math.Min(options.MaxDelay.TotalMilliseconds, exponentialMs);
        return TimeSpan.FromMilliseconds(Random.Shared.NextDouble() * capMs);
    }
}

public static class RetryHandlerExtensions
{
    /// <summary>Adds <see cref="RetryHandler"/> to an IHttpClientFactory client.</summary>
    public static IHttpClientBuilder AddRetryHandler(this IHttpClientBuilder builder, Action<RetryOptions>? configure = null)
    {
        var options = new RetryOptions();
        configure?.Invoke(options);
        return builder.AddHttpMessageHandler(sp => new RetryHandler(options, sp.GetRequiredService<ILogger<RetryHandler>>()));
    }
}

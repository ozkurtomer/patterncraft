# Exponential Backoff Retry Handler (HttpClient)

`RetryHandler` is a `DelegatingHandler` you attach to any `IHttpClientFactory` client.

- Retries `408`, `429`, `500`, `502`, `503`, `504`, `HttpRequestException` and client-side timeouts
- Exponential backoff with **full jitter**: `random(0, base * 2^attempt)`, capped by `MaxDelay`
- Honors `Retry-After` (seconds or HTTP date)
- Only retries idempotent methods (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`, `TRACE`) unless `RetryNonIdempotent = true`
- Respects the caller's `CancellationToken`; never retries a cancelled request

## Usage

```csharp
builder.Services
    .AddHttpClient<GithubClient>(c => c.BaseAddress = new Uri("https://api.github.com"))
    .AddRetryHandler(o =>
    {
        o.MaxRetries = 5;
        o.BaseDelay = TimeSpan.FromMilliseconds(300);
    });
```

## Adapting

- Namespace comes from the destination folder (`{{NAMESPACE}}`).
- In Turkish codebases rename to e.g. `TekrarDenemeHandler` / `TekrarDenemeAyarlari` and translate the log message.
- Bodies built with `StringContent`, `ByteArrayContent` or `JsonContent` are buffered and safe to resend.

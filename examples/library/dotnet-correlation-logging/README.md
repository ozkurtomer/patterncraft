# Correlation ID Middleware + Structured JSON Logging

```
→ GET /orders/42           X-Correlation-ID: 9f1c…   (or generated)
  log {"CorrelationId":"9f1c…","service":"api", "Message":"Loading order 42"}
  → HttpClient call         X-Correlation-ID: 9f1c…   (propagated)
← 200                       X-Correlation-ID: 9f1c…
  log {"Message":"HTTP GET /orders/42 responded 200 in 12.4 ms", "StatusCode":200, "ElapsedMs":12.4}
```

## Usage

```csharp
builder.Logging.AddStructuredJsonLogging();          // JSON console with scopes, UTC timestamps
builder.Services.AddCorrelationId();
builder.Services.AddHttpClient<PaymentsClient>().AddCorrelationIdPropagation();

var app = builder.Build();
app.UseCorrelationId();                               // as early as possible
```

Anywhere in code: `CorrelationContext.Current` returns the id of the running request.

## Safety

Incoming ids are accepted only if they are ≤ 64 chars of `[A-Za-z0-9-_.:]`; anything else is
replaced, so log injection through the header is not possible.

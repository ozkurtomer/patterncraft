# Result Type + Global ProblemDetails Error Handler

Expected failures are **values** (`Result<T>`), unexpected ones are **exceptions**; both end up as the
same `application/problem+json` shape:

```json
{
  "type": "https://tools.ietf.org/html/rfc9110#section-15.5.5",
  "title": "Order 42 was not found.",
  "status": 404,
  "instance": "GET /orders/42",
  "traceId": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "code": "order.not_found"
}
```

## Usage

```csharp
// Program.cs
builder.Services.AddApiErrorHandling();
var app = builder.Build();
app.UseExceptionHandler();

// Service
public Result<OrderDto> Get(int id) =>
    db.Orders.Find(id) is { } o ? o.ToDto() : Error.NotFound("order.not_found", $"Order {id} was not found.");

// Endpoint
app.MapGet("/orders/{id:int}", (int id, OrderService s) => s.Get(id).ToHttpResult());
```

Throwing still works: `throw new NotFoundException("Order 42 was not found.")` → 404.

## Adapting

- Keep `Result.cs` + `AppExceptions.cs` in the Application layer, `GlobalExceptionHandler.cs` in the Api layer.
- Reuse existing exception classes rather than adding parallel ones.
- Translate `UNEXPECTED_ERROR_TITLE` / `VALIDATION_ERROR_TITLE` for Turkish APIs (e.g. "Beklenmeyen bir hata oluştu.").

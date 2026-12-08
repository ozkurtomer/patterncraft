# Angular API Interceptor

```ts
// app.config.ts
export const appConfig: ApplicationConfig = {
  providers: [provideHttpClient(withInterceptors([apiInterceptor]))],
};

// component / service
this.http.get<Order>('/api/orders/42').subscribe({
  error: (e: ApiError) => this.toast(e.message), // title from ProblemDetails, or network message
});
```

- Header `X-Correlation-ID` on every API call (pairs with the `dotnet-correlation-logging` pattern)
- `GET`/`HEAD`/`PUT`/`DELETE`/`OPTIONS` retried on status 0, 408, 429, 500, 502, 503, 504 with backoff `300ms * 2^n` + jitter
- Errors become `ApiError { status, title, detail, code, errors, correlationId }`

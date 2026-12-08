#!/usr/bin/env bash
# Renders every .NET example pattern with its defaults into a fresh ASP.NET Core
# project (via the CLI's template mode) and builds it. Requires the .NET 10 SDK.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
export PATTERNCRAFT_HOME="$WORK/home"
export PATTERNCRAFT_LIBRARY="$REPO/examples/library"

cd "$WORK"
dotnet new web -n Sample.Api -o Sample.Api --framework net10.0 >/dev/null
git init -q .

for id in dotnet-http-retry-handler dotnet-result-problemdetails dotnet-correlation-logging; do
  node "$REPO/dist/cli.js" add "$id" --into "Sample.Api/Patterns/${id//-/_}" --no-llm --yes --no-verify -q
done

# Use the generated extension methods so the wiring compiles too.
cat > Sample.Api/Program.cs <<'CS'
using Sample.Api.Patterns.dotnet_correlation_logging;
using Sample.Api.Patterns.dotnet_http_retry_handler;
using Sample.Api.Patterns.dotnet_result_problemdetails;

var builder = WebApplication.CreateBuilder(args);
builder.Logging.AddStructuredJsonLogging();
builder.Services.AddApiErrorHandling();
builder.Services.AddCorrelationId();
builder.Services.AddHttpClient("upstream").AddRetryHandler(o => o.MaxRetries = 2).AddCorrelationIdPropagation();

var app = builder.Build();
app.UseCorrelationId();
app.UseExceptionHandler();
app.MapGet("/ok", () => Result.Success(42).ToHttpResult());
app.MapGet("/missing", () => ((Result<int>)Error.NotFound("item.not_found", "Item not found")).ToHttpResult());
app.MapGet("/boom", (Func<IResult>)(() => throw new ConflictException("Already exists")));
app.Run();
CS

dotnet build Sample.Api -nologo -v q -warnaserror
echo "dotnet examples OK ($WORK)"

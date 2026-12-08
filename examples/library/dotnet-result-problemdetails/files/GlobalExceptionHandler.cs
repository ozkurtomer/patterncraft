using System.Diagnostics;
using System.Linq;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace {{NAMESPACE}};

/// <summary>
/// Turns every unhandled exception into RFC 9457 ProblemDetails. Known <see cref="AppException"/>s keep
/// their message; anything else is logged and hidden behind a generic 500.
/// </summary>
public sealed class GlobalExceptionHandler(IProblemDetailsService problemDetails, ILogger<GlobalExceptionHandler> logger)
    : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext httpContext, Exception exception, CancellationToken cancellationToken)
    {
        if (exception is OperationCanceledException && httpContext.RequestAborted.IsCancellationRequested)
        {
            // Client went away; nothing useful to send.
            httpContext.Response.StatusCode = 499;
            return true;
        }

        var problem = exception switch
        {
            ValidationException v => ProblemFactory.Validation(v.Message, v.Code, v.Errors),
            AppException app => ProblemFactory.Create(app.Type, app.Message, app.Code),
            BadHttpRequestException bad => ProblemFactory.Create(ErrorType.Validation, bad.Message, "bad_request"),
            _ => null,
        };

        if (problem is null)
        {
            logger.LogError(exception, "Unhandled exception for {Method} {Path}", httpContext.Request.Method, httpContext.Request.Path);
            problem = ProblemFactory.Create(ErrorType.Failure, "{{UNEXPECTED_ERROR_TITLE}}", "unexpected");
        }

        httpContext.Response.StatusCode = problem.Status ?? StatusCodes.Status500InternalServerError;
        return await problemDetails.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = httpContext,
            ProblemDetails = problem,
            Exception = exception,
        });
    }
}

/// <summary>Builds ProblemDetails from <see cref="ErrorType"/> / <see cref="Error"/>.</summary>
public static class ProblemFactory
{
    public static int StatusCodeFor(ErrorType type) => type switch
    {
        ErrorType.Validation => StatusCodes.Status400BadRequest,
        ErrorType.Unauthorized => StatusCodes.Status401Unauthorized,
        ErrorType.Forbidden => StatusCodes.Status403Forbidden,
        ErrorType.NotFound => StatusCodes.Status404NotFound,
        ErrorType.Conflict => StatusCodes.Status409Conflict,
        _ => StatusCodes.Status500InternalServerError,
    };

    public static ProblemDetails Create(ErrorType type, string title, string code)
    {
        var problem = new ProblemDetails { Status = StatusCodeFor(type), Title = title };
        problem.Extensions["code"] = code;
        return problem;
    }

    public static ProblemDetails Validation(string title, string code, IReadOnlyDictionary<string, string[]> errors)
    {
        var problem = new ValidationProblemDetails(errors.ToDictionary(e => e.Key, e => e.Value))
        {
            Status = StatusCodes.Status400BadRequest,
            Title = string.IsNullOrWhiteSpace(title) ? "{{VALIDATION_ERROR_TITLE}}" : title,
        };
        problem.Extensions["code"] = code;
        return problem;
    }

    public static ProblemDetails FromError(Error error) =>
        error.Type == ErrorType.Validation && error.Details is not null
            ? Validation(error.Message, error.Code, error.Details)
            : Create(error.Type, error.Message, error.Code);
}

public static class ResultHttpExtensions
{
    /// <summary>200 with the value, or ProblemDetails for the error.</summary>
    public static IResult ToHttpResult<T>(this Result<T> result) =>
        result.Match(value => Results.Ok(value), error => Problem(error));

    /// <summary>204 on success, or ProblemDetails for the error.</summary>
    public static IResult ToHttpResult(this Result result) =>
        result.Match(() => Results.NoContent(), error => Problem(error));

    private static IResult Problem(Error error)
    {
        var problem = ProblemFactory.FromError(error);
        return Results.Problem(problem);
    }
}

public static class ApiErrorHandlingExtensions
{
    /// <summary>Registers ProblemDetails (with instance + traceId) and the global exception handler.</summary>
    public static IServiceCollection AddApiErrorHandling(this IServiceCollection services)
    {
        services.AddProblemDetails(options =>
            options.CustomizeProblemDetails = ctx =>
            {
                ctx.ProblemDetails.Instance ??= $"{ctx.HttpContext.Request.Method} {ctx.HttpContext.Request.Path}";
                ctx.ProblemDetails.Extensions.TryAdd("traceId", Activity.Current?.Id ?? ctx.HttpContext.TraceIdentifier);
            });
        services.AddExceptionHandler<GlobalExceptionHandler>();
        return services;
    }
}

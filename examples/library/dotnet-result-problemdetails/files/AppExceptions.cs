namespace {{NAMESPACE}};

/// <summary>Base class for exceptions that carry a known <see cref="ErrorType"/>.</summary>
public abstract class AppException(string message, ErrorType type, string code) : Exception(message)
{
    public ErrorType Type { get; } = type;
    public string Code { get; } = code;
}

public sealed class NotFoundException(string message, string code = "not_found")
    : AppException(message, ErrorType.NotFound, code);

public sealed class ConflictException(string message, string code = "conflict")
    : AppException(message, ErrorType.Conflict, code);

public sealed class UnauthorizedException(string message, string code = "unauthorized")
    : AppException(message, ErrorType.Unauthorized, code);

public sealed class ForbiddenException(string message, string code = "forbidden")
    : AppException(message, ErrorType.Forbidden, code);

public sealed class ValidationException(string message, IReadOnlyDictionary<string, string[]>? errors = null, string code = "validation")
    : AppException(message, ErrorType.Validation, code)
{
    public IReadOnlyDictionary<string, string[]> Errors { get; } = errors ?? new Dictionary<string, string[]>();
}

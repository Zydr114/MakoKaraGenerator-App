using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReviewRegionDto([property: JsonRequired] double X, [property: JsonRequired] double Y,
    [property: JsonRequired] double Width, [property: JsonRequired] double Height);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReviewNoteDto([property: JsonRequired] string AnnotationId, [property: JsonRequired] string Text,
    [property: JsonRequired] string Intent, [property: JsonRequired] string Scope, int? FrameIndex = null,
    ReviewRegionDto? Region = null, string? BranchId = null, string? LineId = null, string? ApplicationId = null,
    string? RecipeId = null, string? NodeId = null,
    string? TokenId = null, string? ClipId = null, int? EndFrameIndex = null);

public sealed record ReviewReplyDto(string AnnotationId, string Text, string? Evidence = null);

public sealed record ReviewFilmDto(string ArtifactId, string MimeType, int Width, int Height,
    int FpsNumerator, int FpsDenominator, int FrameCount, string DurationUs, string SizeBytes, string Sha256, bool HasAudio);

public sealed record ReviewPreviewDto(string ArtifactId, int Width, int Height, int FpsNumerator,
    int FpsDenominator, int FrameCount, string DurationUs, string SourceSha256, bool HasAudio);

public sealed record ReviewRoundDto(string RoundId, string ProjectRevision, string ReviewRevision, string State,
    string Summary, DateTimeOffset CreatedAtUtc, ReviewNoteDto[] Notes, ReviewReplyDto[] Replies, ReviewFilmDto? Film = null,
    string? ParentRoundId = null, string? Feedback = null, string? Error = null, string? AlignedRevision = null,
    string? Evidence = null, ReviewPreviewDto? Preview = null);

public sealed record CollaborationResponse(string ProjectSessionId, string ProjectRevision, ReviewRoundDto[] Rounds,
    string ProtocolVersion = BackendProtocol.Version);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReviewChangeRequest([property: JsonRequired] string RoundId,
    [property: JsonRequired] string ExpectedReviewRevision, [property: JsonRequired] string Action,
    [property: JsonRequired] RequestMetadataDto Metadata, ReviewNoteDto[]? Notes = null, string? Feedback = null,
    string? ExpectedRevision = null);

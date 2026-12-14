namespace CV_Generator.Dto;

public record ApplicationResponseDto(
    Guid Id,
    Guid CandidateId,
    Guid? CvVersionId,
    Guid? JobOfferId,
    string CompanyName,
    Guid? CompanyId,
    string? CompanyLogoUrl,
    string PositionTitle,
    string? OfferSource,
    string Status,
    DateTime? AppliedAt,
    DateTime UpdatedAt,
    string? Notes,
    string Origin = "MANUAL",
    string? InternshipType = null,
    string? WorkType = null,
    string? Domain = null,
    string Priority = "MEDIUM",
    List<StatusHistoryDto>? History = null,
    List<AttemptResponseDto>? Attempts = null,
    List<ScheduleAttachmentRef>? Attachments = null,
    DateTime? FollowUpDate = null,
    string FollowUpStatus = "NONE",
    int InterviewCount = 0
);

public record StatusHistoryDto(
    Guid Id,
    string? OldStatus,
    string NewStatus,
    DateTime ChangedAt,
    string? ChangedBy,
    string? Comment
);

public record CreateApplicationDto(
    Guid CandidateId,
    Guid? CvVersionId,
    Guid? JobOfferId,
    string CompanyName,
    string PositionTitle,
    string? OfferSource,
    string? Notes,
    string Origin = "MANUAL",
    string Status = "APPLIED",
    bool AllowDuplicate = false,
    string? InternshipType = null,
    string? WorkType = null,
    string? Domain = null,
    string Priority = "MEDIUM",
    DateTime? AppliedAt = null,
    List<ScheduleAttachmentRef>? Attachments = null
);

public record UpdateStatusDto(
    string Status,
    string? Comment,
    DateTime? ChangedAt = null,
    int? InterviewCount = null
);

public record UpdateApplicationDto(
    string? CompanyName,
    string? PositionTitle,
    string? OfferSource,
    string? Notes,
    string? InternshipType = null,
    string? WorkType = null,
    string? Domain = null,
    string? Priority = null,
    List<ScheduleAttachmentRef>? Attachments = null,
    Guid? CvVersionId = null,
    DateTime? FollowUpDate = null,
    bool ClearFollowUp = false
);

public record ApplicationDomainDto(
    Guid Id,
    string Name,
    int ApplicationCount = 0,
    DateTime? CreatedAt = null
);

public record CreateApplicationDomainDto(
    string Name
);

public record UpdateApplicationDomainDto(
    string Name
);

public record ApplicationDomainCheckDto(
    bool Exists,
    List<string> SimilarNames
);

/// <summary>
/// Decision taken on a follow-up reminder: promote the application to REJECTED / ACCEPTED / INTERVIEW
/// (or KEEP to dismiss the reminder without changing status).
/// </summary>
public record FollowUpActionDto(
    string Action
);

public record DuplicateCheckRequestDto(
    string CompanyName,
    string PositionTitle,
    Guid? JobOfferId = null,
    Guid? ExcludeApplicationId = null
);

public record DuplicateMatchDto(
    Guid Id,
    string CompanyName,
    string PositionTitle,
    string Status,
    DateTime? AppliedAt,
    DateTime UpdatedAt,
    bool SameJobOffer
);

public record DuplicateCheckResponseDto(
    bool HasDuplicates,
    List<DuplicateMatchDto> Matches
);

public record CreateAttemptDto(
    string Channel,
    string InitiatedBy = "USER",
    string Status = "DRAFT",
    string? Subject = null,
    string? Body = null,
    string? RecipientName = null,
    string? RecipientContact = null,
    Guid? ContactId = null,
    string? ChannelMetadataJson = null,
    Guid? CvVersionId = null,
    Guid? CoverLetterVersionId = null,
    List<ScheduleAttachmentRef>? Attachments = null,
    DateTime? SentAt = null,
    string? FailureReason = null
);

public record UpdateAttemptDto(
    string? Status = null,
    string? Subject = null,
    string? Body = null,
    string? RecipientName = null,
    string? RecipientContact = null,
    Guid? ContactId = null,
    string? ChannelMetadataJson = null,
    Guid? CvVersionId = null,
    Guid? CoverLetterVersionId = null,
    List<ScheduleAttachmentRef>? Attachments = null,
    DateTime? SentAt = null,
    string? FailureReason = null
);

public record ContactSummaryDto(
    Guid Id,
    string Name,
    string Email,
    string? Company,
    string? Position,
    bool IsFavorite
);

/// <summary>Payload for sending a composed attempt email through Gmail and logging
/// it as a SENT attempt (subject/body/recipients/CV/cover letter/attachments).</summary>
public record SendAttemptDto(
    string RecipientContact,
    string? RecipientName = null,
    Guid? ContactId = null,
    string? Subject = null,
    string? Body = null,
    Guid? CvVersionId = null,
    Guid? CoverLetterVersionId = null,
    List<ScheduleAttachmentRef>? Attachments = null
);

/// <summary>Saves an outreach message generated in Tools (e.g. a LinkedIn message) as a tracked
/// application: upserts the company + a LinkedIn/phone-keyed contact, creates a SAVED application,
/// and logs the message as a DRAFT LINKEDIN_MESSAGE attempt on it.</summary>
public record SaveAsApplyDto(
    string CompanyName,
    string Message,
    string? PositionTitle = null,
    Guid? CvVersionId = null,
    string? ContactName = null,
    string? ContactEmail = null,
    string? ContactPhone = null,
    string? ContactLinkedInUrl = null,
    bool AllowDuplicate = false
);

public record SaveAsApplyResultDto(
    Guid ApplicationId,
    Guid CompanyId,
    Guid? ContactId,
    Guid AttemptId,
    bool CompanyCreated,
    bool ContactCreated
);

public record AttemptResponseDto(
    Guid Id,
    Guid ApplicationId,
    int AttemptNumber,
    string Channel,
    string InitiatedBy,
    string Status,
    string? Subject,
    string? Body,
    string? RecipientName,
    string? RecipientContact,
    Guid? ContactId,
    ContactSummaryDto? Contact,
    string? ChannelMetadataJson,
    Guid? CvVersionId,
    Guid? CoverLetterVersionId,
    string? CoverLetterTitle,
    List<ScheduleAttachmentRef>? Attachments,
    DateTime? SentAt,
    string? FailureReason,
    DateTime CreatedAt,
    DateTime UpdatedAt
);

public record ApplicationStatisticsDto(
    int Total,
    int Saved,
    int Applied,
    int Screening,
    int Interview,
    int Offer,
    int Accepted,
    int Rejected,
    int Withdrawn
);

public record MonthlyTrendDto(
    int Year,
    int Month,
    int Saved,
    int Applied,
    int Screening,
    int Interview,
    int Offer,
    int Accepted,
    int Rejected,
    int Withdrawn
);

public record DailyTrendDto(
    DateTime Date,
    int Saved,
    int Applied,
    int Screening,
    int Interview,
    int Offer,
    int Accepted,
    int Rejected,
    int Withdrawn
);

public record StatisticsTrendsDto(
    ApplicationStatisticsDto Current,
    List<MonthlyTrendDto> MonthlyTrends,
    double? AverageResponseTimeDays
);

public record SeedApplicationsDto(
    int Count = 500,
    int MonthsBack = 12
);

public record SeedResultDto(
    int ApplicationsCreated,
    int StatusHistoryCreated,
    Guid CandidateId
);

public record ActivityItemDto(
    Guid ApplicationId,
    string CompanyName,
    string PositionTitle,
    string? OldStatus,
    string NewStatus,
    DateTime ChangedAt,
    string? Comment
);

public record ActivityFeedDto(
    List<ActivityItemDto> Items,
    int Total
);

public record ApplicationListDto(
    List<ApplicationResponseDto> Items,
    int Total,
    int Page,
    int PageSize
);

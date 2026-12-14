using Google.Apis.Auth.OAuth2;
using Google.Apis.Auth.OAuth2.Flows;
using Google.Apis.Auth.OAuth2.Responses;
using Microsoft.EntityFrameworkCore;
using CV_Generator.Data;
using CV_Generator.Models;

namespace CV_Generator.Services;

public interface IGmailTokenRefresher
{
    /// <summary>
    /// Ensures the connection's access token is valid for the next few minutes:
    /// does nothing when it is still fresh, otherwise exchanges the refresh token with Google and
    /// persists the new access token + expiry. Throws <see cref="GmailReauthRequiredException"/>
    /// when the token permanently can't be refreshed (invalid_grant / missing refresh token),
    /// in which case the connection is flagged NeedsReauth.
    /// </summary>
    Task EnsureFreshAsync(GmailConnection connection, CancellationToken ct = default);
}

public class GmailTokenRefresher : IGmailTokenRefresher
{
    private const string RefreshScope = "https://www.googleapis.com/auth/gmail.send";
    private static readonly TimeSpan RefreshWindow = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan RefreshTimeout = TimeSpan.FromSeconds(30);

    private readonly AppDbContext _db;
    private readonly IAesEncryptionService _aes;
    private readonly ILogger<GmailTokenRefresher> _logger;
    private readonly string _clientId;
    private readonly string _clientSecret;

    public GmailTokenRefresher(
        AppDbContext db,
        IAesEncryptionService aes,
        IConfiguration config,
        ILogger<GmailTokenRefresher> logger)
    {
        _db = db;
        _aes = aes;
        _logger = logger;
        _clientId = Environment.GetEnvironmentVariable("GOOGLE_CLIENT_ID")
            ?? throw new InvalidOperationException("GOOGLE_CLIENT_ID is not set");
        _clientSecret = Environment.GetEnvironmentVariable("GOOGLE_CLIENT_SECRET")
            ?? throw new InvalidOperationException("GOOGLE_CLIENT_SECRET is not set");
    }

    public async Task EnsureFreshAsync(GmailConnection connection, CancellationToken ct = default)
    {
        if (connection.TokenExpiresAt == default ||
            DateTime.UtcNow < connection.TokenExpiresAt.Subtract(RefreshWindow))
        {
            return;
        }

        var refreshToken = _aes.Decrypt(connection.EncryptedRefreshToken);
        if (string.IsNullOrWhiteSpace(refreshToken))
        {
            _logger.LogWarning("Gmail connection for user {UserId} has no refresh token — re-auth required", connection.UserId);
            await MarkReauthAsync(connection, "missing refresh token", ct);
            throw new GmailReauthRequiredException();
        }

        var flow = new GoogleAuthorizationCodeFlow(new GoogleAuthorizationCodeFlow.Initializer
        {
            ClientSecrets = new ClientSecrets
            {
                ClientId = _clientId,
                ClientSecret = _clientSecret
            },
            Scopes = new[] { RefreshScope }
        });

        try
        {
            // NOTE: Google's signature is RefreshTokenAsync(userId, refreshToken, ct) — userId FIRST.
            // Bound the network call: a stalled connection to Google must never hang a send/run.
            using var refreshCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            refreshCts.CancelAfter(RefreshTimeout);
            var token = await flow.RefreshTokenAsync(connection.UserId.ToString(), refreshToken, refreshCts.Token);

            connection.EncryptedAccessToken = _aes.Encrypt(token.AccessToken);
            if (!string.IsNullOrWhiteSpace(token.RefreshToken))
                connection.EncryptedRefreshToken = _aes.Encrypt(token.RefreshToken);
            connection.TokenExpiresAt = DateTime.UtcNow.AddSeconds(token.ExpiresInSeconds ?? 3600);
            connection.NeedsReauth = false;
            connection.LastTokenErrorAt = null;
            connection.LastTokenError = null;

            await _db.SaveChangesAsync(ct);
            _logger.LogInformation("Refreshed Gmail token for user {UserId}", connection.UserId);
        }
        catch (TokenResponseException ex) when (IsPermanentError(ex.Error?.Error))
        {
            _logger.LogWarning(ex,
                "Gmail token refresh permanently failed ({Error}) for user {UserId} — re-auth required",
                ex.Error?.Error, connection.UserId);
            await MarkReauthAsync(connection, ex.Error?.Error ?? "invalid_grant", ct);
            throw new GmailReauthRequiredException();
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            // Timed out talking to Google. Do NOT flag re-auth (the token may be fine);
            // surface a transient error so the caller reports a retryable failure.
            _logger.LogWarning("Gmail token refresh timed out after {Seconds}s for user {UserId}",
                RefreshTimeout.TotalSeconds, connection.UserId);
            throw new InvalidOperationException(
                $"Gmail did not respond within {RefreshTimeout.TotalSeconds:0} seconds while refreshing the session. Check your connection and retry.");
        }
        catch (TokenResponseException ex)
        {
            // Non-permanent rejection (e.g. temporarily_unavailable, server_error, rate limit):
            // do NOT permanently flip NeedsReauth in the DB so a transient Google hiccup
            // doesn't lock out the Mailbox page until manual reconnect.
            _logger.LogWarning(ex,
                "Gmail token refresh transiently rejected ({Error}) for user {UserId}",
                ex.Error?.Error, connection.UserId);
            throw new InvalidOperationException(
                $"Gmail token refresh temporarily failed ({ex.Error?.Error ?? "token_rejected"}). Please retry.", ex);
        }
    }

    private static bool IsPermanentError(string? error) =>
        error is "invalid_grant" or "invalid_client" or "disabled_user" or "invalid_scope" or "unauthorized_client";

    private async Task MarkReauthAsync(GmailConnection connection, string error, CancellationToken ct)
    {
        connection.NeedsReauth = true;
        connection.LastTokenErrorAt = DateTime.UtcNow;
        connection.LastTokenError = error;
        await _db.SaveChangesAsync(ct);
    }
}
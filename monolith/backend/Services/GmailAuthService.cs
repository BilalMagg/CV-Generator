using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using CV_Generator.Data;
using CV_Generator.Models;
using CV_Generator.Services;

namespace CV_Generator.Services;

public class GmailAuthService : IGmailAuthService
{
    private static readonly string[] Scopes =
    [
        "openid",
        "email",
        "profile",
        "https://www.googleapis.com/auth/gmail.send"
    ];

    private readonly AppDbContext _db;
    private readonly IAesEncryptionService _aes;
    private readonly IGmailTokenRefresher _tokenRefresher;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<GmailAuthService> _logger;
    private readonly string _clientId;
    private readonly string _clientSecret;
    private readonly string? _callbackBaseUrl;

    public GmailAuthService(
        AppDbContext db,
        IAesEncryptionService aes,
        IGmailTokenRefresher tokenRefresher,
        IHttpClientFactory httpClientFactory,
        IConfiguration config,
        ILogger<GmailAuthService> logger)
    {
        _db = db;
        _aes = aes;
        _tokenRefresher = tokenRefresher;
        _httpClientFactory = httpClientFactory;
        _logger = logger;
        _clientId = Environment.GetEnvironmentVariable("GOOGLE_CLIENT_ID")
            ?? throw new InvalidOperationException("GOOGLE_CLIENT_ID is not set");
        _clientSecret = Environment.GetEnvironmentVariable("GOOGLE_CLIENT_SECRET")
            ?? throw new InvalidOperationException("GOOGLE_CLIENT_SECRET is not set");
        _callbackBaseUrl = config.GetValue<string>("Gmail:CallbackBaseUrl")?.TrimEnd('/');
    }

    private string ResolveRedirectUri(string? requestBaseUrl)
    {
        var baseUrl = !string.IsNullOrWhiteSpace(_callbackBaseUrl)
            ? _callbackBaseUrl
            : (!string.IsNullOrWhiteSpace(requestBaseUrl) ? requestBaseUrl.TrimEnd('/') : "http://localhost:8080");
        return $"{baseUrl}/api/gmail/callback";
    }

    public string GetOAuthUrl(Guid userId, string? returnUrl = null, string? callbackBaseUrl = null)
    {
        var redirectUri = ResolveRedirectUri(callbackBaseUrl);
        var scope = Uri.EscapeDataString(string.Join(" ", Scopes));
        var state = GenerateSignedState(userId, returnUrl);

        return $"https://accounts.google.com/o/oauth2/v2/auth" +
               $"?client_id={Uri.EscapeDataString(_clientId)}" +
               $"&redirect_uri={Uri.EscapeDataString(redirectUri)}" +
               $"&response_type=code" +
               $"&scope={scope}" +
               $"&access_type=offline" +
               $"&prompt=consent" +
               $"&state={Uri.EscapeDataString(state)}";
    }

    public string GenerateSignedState(Guid userId, string? returnUrl = null)
    {
        var timestamp = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var safeReturn = string.IsNullOrWhiteSpace(returnUrl) ? "" : Uri.EscapeDataString(returnUrl);
        var rawPayload = $"{userId}|{safeReturn}|{timestamp}";
        var signature = ComputeHmac(rawPayload);
        return $"{rawPayload}|{signature}";
    }

    public bool TryValidateState(string state, out Guid userId, out string returnUrl)
    {
        userId = Guid.Empty;
        returnUrl = "/mailbox";

        if (string.IsNullOrWhiteSpace(state)) return false;

        var parts = state.Split('|');
        // Backward-compatible fallback for legacy simple userId states
        if (parts.Length == 1 && Guid.TryParse(parts[0], out var legacyId))
        {
            userId = legacyId;
            return true;
        }
        if (parts.Length == 2 && Guid.TryParse(parts[0], out var legacyIdWithReturn))
        {
            userId = legacyIdWithReturn;
            if (!string.IsNullOrWhiteSpace(parts[1])) returnUrl = Uri.UnescapeDataString(parts[1]);
            return true;
        }

        if (parts.Length < 4) return false;

        if (!Guid.TryParse(parts[0], out userId)) return false;
        var encodedReturn = parts[1];
        if (!long.TryParse(parts[2], out var timestamp)) return false;
        var signature = parts[3];

        // Check expiration (15 minutes)
        var age = DateTimeOffset.UtcNow.ToUnixTimeSeconds() - timestamp;
        if (age < -60 || age > 900)
        {
            _logger.LogWarning("Expired OAuth state token for user {UserId}", userId);
            userId = Guid.Empty;
            return false;
        }

        var rawPayload = $"{userId}|{encodedReturn}|{timestamp}";
        var expectedSignature = ComputeHmac(rawPayload);

        if (!CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(signature),
            Encoding.UTF8.GetBytes(expectedSignature)))
        {
            _logger.LogWarning("Invalid OAuth state signature for user {UserId}", userId);
            userId = Guid.Empty;
            return false;
        }

        if (!string.IsNullOrWhiteSpace(encodedReturn))
        {
            returnUrl = Uri.UnescapeDataString(encodedReturn);
        }

        return true;
    }

    private static string ComputeHmac(string data)
    {
        var key = Environment.GetEnvironmentVariable("GMAIL_TOKEN_ENCRYPTION_KEY") ?? "propel-oauth-fallback-key-32bytes-len";
        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(key));
        var hash = hmac.ComputeHash(Encoding.UTF8.GetBytes(data));
        return Convert.ToHexString(hash);
    }

    public async Task HandleCallbackAsync(string code, string state, string? callbackBaseUrl = null)
    {
        if (!TryValidateState(state, out var userId, out _))
        {
            _logger.LogWarning("Invalid state in OAuth callback: {State}", state);
            return;
        }

        var redirectUri = ResolveRedirectUri(callbackBaseUrl);

        var tokenResponse = await ExchangeCodeAsync(code, redirectUri);

        var gmailAddress = await GetGmailAddressAsync(tokenResponse);

        var existing = await _db.Set<GmailConnection>()
            .FirstOrDefaultAsync(c => c.UserId == userId);

        var refreshToken = tokenResponse.RefreshToken;
        if (string.IsNullOrEmpty(refreshToken) && existing is not null)
        {
            refreshToken = _aes.Decrypt(existing.EncryptedRefreshToken);
            _logger.LogInformation("Preserved existing refresh token for user {UserId}", userId);
        }

        if (existing is not null)
        {
            _db.Set<GmailConnection>().Remove(existing);
        }

        var connection = new GmailConnection
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            GmailAddress = gmailAddress,
            EncryptedAccessToken = _aes.Encrypt(tokenResponse.AccessToken),
            EncryptedRefreshToken = _aes.Encrypt(refreshToken),
            TokenExpiresAt = DateTime.UtcNow.AddSeconds(tokenResponse.ExpiresInSeconds),
            ConnectedAt = DateTime.UtcNow
        };

        _db.Set<GmailConnection>().Add(connection);
        await _db.SaveChangesAsync();
    }

    public async Task<GmailConnectionStatus?> GetStatusAsync(Guid userId)
    {
        var connection = await _db.Set<GmailConnection>()
            .FirstOrDefaultAsync(c => c.UserId == userId && !c.IsRevoked);

        if (connection is null) return null;

        var needsReauth = connection.NeedsReauth;

        try
        {
            // Opportunistically refresh an expiring token so the UI can report
            // the real connection health (a dead refresh token flips NeedsReauth,
            // while a working refresh also self-heals a stale NeedsReauth flag).
            await _tokenRefresher.EnsureFreshAsync(connection);
            needsReauth = connection.NeedsReauth;
        }
        catch (GmailReauthRequiredException)
        {
            needsReauth = true;
        }
        catch (Exception ex)
        {
            // Transient (network/5xx) — the current token may still work for sends.
            _logger.LogWarning(ex, "Gmail status check refresh failed transiently for user {UserId}", userId);
        }

        return new GmailConnectionStatus
        {
            Email = connection.GmailAddress,
            ConnectedAt = connection.ConnectedAt,
            NeedsReauth = needsReauth
        };
    }

    public async Task DisconnectAsync(Guid userId)
    {
        var connection = await _db.Set<GmailConnection>()
            .FirstOrDefaultAsync(c => c.UserId == userId && !c.IsRevoked);

        if (connection is null) return;

        try
        {
            var accessToken = _aes.Decrypt(connection.EncryptedAccessToken);
            using var client = _httpClientFactory.CreateClient();
            var content = new FormUrlEncodedContent(new[]
            {
                new KeyValuePair<string, string>("token", accessToken)
            });
            await client.PostAsync("https://oauth2.googleapis.com/revoke", content);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to revoke Google token for user {UserId}", userId);
        }

        connection.IsRevoked = true;
        await _db.SaveChangesAsync();
    }

    private async Task<GoogleTokenResponse> ExchangeCodeAsync(string code, string redirectUri)
    {
        using var client = _httpClientFactory.CreateClient();
        var content = new FormUrlEncodedContent(new[]
        {
            new KeyValuePair<string, string>("code", code),
            new KeyValuePair<string, string>("client_id", _clientId),
            new KeyValuePair<string, string>("client_secret", _clientSecret),
            new KeyValuePair<string, string>("redirect_uri", redirectUri),
            new KeyValuePair<string, string>("grant_type", "authorization_code")
        });

        var response = await client.PostAsync("https://oauth2.googleapis.com/token", content);
        response.EnsureSuccessStatusCode();

        return await response.Content.ReadFromJsonAsync<GoogleTokenResponse>()
            ?? throw new InvalidOperationException("Failed to deserialize token response");
    }

    private async Task<string> GetGmailAddressAsync(GoogleTokenResponse token)
    {
        if (!string.IsNullOrEmpty(token.IdToken))
            return ExtractEmailFromIdToken(token.IdToken);

        _logger.LogInformation("id_token not present, falling back to userinfo endpoint");

        using var client = _httpClientFactory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token.AccessToken);

        var response = await client.GetAsync("https://www.googleapis.com/oauth2/v3/userinfo");
        response.EnsureSuccessStatusCode();

        var info = await response.Content.ReadFromJsonAsync<GoogleUserInfo>()
            ?? throw new InvalidOperationException("Failed to deserialize userinfo response");

        return info.Email;
    }

    private static string ExtractEmailFromIdToken(string idToken)
    {
        var parts = idToken.Split('.');
        if (parts.Length != 3)
            throw new InvalidOperationException($"Invalid id_token format: expected 3 parts, got {parts.Length} (first 50 chars: {idToken[..Math.Min(50, idToken.Length)]})");

        var payload = parts[1]
            .Replace('-', '+')
            .Replace('_', '/');

        switch (payload.Length % 4)
        {
            case 2: payload += "=="; break;
            case 3: payload += "="; break;
        }

        var bytes = Convert.FromBase64String(payload);
        var json = System.Text.Encoding.UTF8.GetString(bytes);
        var doc = JsonDocument.Parse(json);
        return doc.RootElement.GetProperty("email").GetString()
            ?? throw new InvalidOperationException("email claim not found in id_token");
    }

    private class GoogleTokenResponse
    {
        [JsonPropertyName("access_token")]
        public string AccessToken { get; set; } = string.Empty;

        [JsonPropertyName("refresh_token")]
        public string RefreshToken { get; set; } = string.Empty;

        [JsonPropertyName("expires_in")]
        public int ExpiresInSeconds { get; set; }

        [JsonPropertyName("token_type")]
        public string TokenType { get; set; } = string.Empty;

        [JsonPropertyName("id_token")]
        public string IdToken { get; set; } = string.Empty;
    }

    private class GoogleUserInfo
    {
        [JsonPropertyName("email")]
        public string Email { get; set; } = string.Empty;
    }
}

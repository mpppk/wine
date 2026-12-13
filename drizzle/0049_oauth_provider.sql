-- Better Auth 1.7 MCP provider. Keep 1.6 registrations and tokens isolated
-- through the deployment window. Clients register again after the switch.
CREATE TABLE IF NOT EXISTS oauth_client (
 id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL UNIQUE, client_secret TEXT,
 client_discovery_id TEXT, disabled INTEGER, skip_consent INTEGER, enable_end_session INTEGER,
 subject_type TEXT, scopes TEXT, client_credentials_scopes TEXT,
 user_id TEXT REFERENCES user(id) ON DELETE CASCADE, created_at INTEGER, updated_at INTEGER,
 name TEXT, uri TEXT, icon TEXT, contacts TEXT, tos TEXT, policy TEXT, software_id TEXT,
 software_version TEXT, software_statement TEXT, redirect_uris TEXT NOT NULL,
 post_logout_redirect_uris TEXT, backchannel_logout_uri TEXT,
 backchannel_logout_session_required INTEGER, token_endpoint_auth_method TEXT,
 application_type TEXT, jwks TEXT, jwks_uri TEXT, grant_types TEXT, response_types TEXT,
 require_pkce INTEGER, dpop_bound_access_tokens INTEGER, reference_id TEXT, metadata TEXT
);
CREATE TABLE IF NOT EXISTS oauth_resource (
 id TEXT PRIMARY KEY NOT NULL, identifier TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 access_token_ttl INTEGER, refresh_token_ttl INTEGER, signing_algorithm TEXT, signing_key_id TEXT,
 allowed_scopes TEXT, custom_claims TEXT, dpop_bound_access_tokens_required INTEGER,
 disabled INTEGER, created_at INTEGER, updated_at INTEGER, policy_version INTEGER, metadata TEXT
);
CREATE TABLE IF NOT EXISTS oauth_client_resource (
 id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
 resource_id TEXT NOT NULL REFERENCES oauth_resource(identifier) ON DELETE CASCADE,
 metadata TEXT, created_at INTEGER, UNIQUE(client_id, resource_id)
);
CREATE TABLE IF NOT EXISTS oauth_refresh_token (
 id TEXT PRIMARY KEY NOT NULL, token TEXT NOT NULL UNIQUE,
 client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
 session_id TEXT REFERENCES session(id) ON DELETE SET NULL,
 user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, reference_id TEXT,
 authorization_code_id TEXT, resources TEXT, requested_user_info_claims TEXT,
 expires_at INTEGER, created_at INTEGER, revoked INTEGER, rotated_at INTEGER,
 rotation_replay_response TEXT, rotation_replay_expires_at INTEGER, auth_time INTEGER,
 confirmation TEXT, scopes TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_provider_access_token (
 id TEXT PRIMARY KEY NOT NULL, token TEXT UNIQUE,
 client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
 session_id TEXT REFERENCES session(id) ON DELETE SET NULL,
 user_id TEXT REFERENCES user(id) ON DELETE CASCADE, reference_id TEXT,
 authorization_code_id TEXT, resources TEXT, requested_user_info_claims TEXT,
 refresh_id TEXT REFERENCES oauth_refresh_token(id) ON DELETE CASCADE,
 expires_at INTEGER, created_at INTEGER, revoked INTEGER, confirmation TEXT, scopes TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_provider_consent (
 id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
 user_id TEXT REFERENCES user(id) ON DELETE CASCADE, reference_id TEXT, resources TEXT,
 requested_user_info_claims TEXT, scopes TEXT NOT NULL, created_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_client_assertion (
 id TEXT PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_refresh_user ON oauth_refresh_token(user_id);
CREATE INDEX IF NOT EXISTS oauth_refresh_code ON oauth_refresh_token(authorization_code_id);
CREATE INDEX IF NOT EXISTS oauth_access_user ON oauth_provider_access_token(user_id);
CREATE INDEX IF NOT EXISTS oauth_access_code ON oauth_provider_access_token(authorization_code_id);
CREATE INDEX IF NOT EXISTS oauth_access_refresh ON oauth_provider_access_token(refresh_id);
CREATE INDEX IF NOT EXISTS oauth_consent_user_client ON oauth_provider_consent(user_id,client_id);

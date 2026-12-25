import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// Test-only public settings. No test uses a developer's local Cognito configuration.
export function configureCognito() {
  vi.stubEnv("VITE_COGNITO_AUTHORITY", "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_TestPool");
  vi.stubEnv("VITE_COGNITO_CLIENT_ID", "testclient");
  vi.stubEnv("VITE_COGNITO_DOMAIN", "https://test-only.auth.us-west-2.amazoncognito.com");
  vi.stubEnv("VITE_COGNITO_REDIRECT_URI", "http://localhost:5173/auth/callback");
  vi.stubEnv("VITE_COGNITO_LOGOUT_URI", "http://localhost:5173/");
}

beforeEach(() => {
  vi.stubEnv("VITE_COGNITO_AUTHORITY", "");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network disabled in tests")));
  vi.stubGlobal("scrollTo", vi.fn());
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

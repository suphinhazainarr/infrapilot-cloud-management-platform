import { CognitoJwtVerifier } from "aws-jwt-verify";
import {
  JwtInvalidClaimError, JwtInvalidSignatureAlgorithmError, JwtInvalidSignatureError,
  JwtParseError, JwtWithoutValidKidError, KidNotFoundInJwksError, ParameterValidationError,
  WaitPeriodNotYetEndedJwkError,
} from "aws-jwt-verify/error";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { SimpleJwksCache } from "aws-jwt-verify/jwk";
import type { AuthConfig } from "./auth.config.js";
import type { AuthenticatedUser } from "./auth.types.js";

function isInvalidToken(error: unknown) {
  // With fixed verifier options an unconfigured or missing issuer raises ParameterValidationError.
  return error instanceof ParameterValidationError ||
    error instanceof JwtParseError ||
    error instanceof JwtInvalidClaimError ||
    error instanceof JwtInvalidSignatureError ||
    error instanceof JwtInvalidSignatureAlgorithmError ||
    error instanceof JwtWithoutValidKidError ||
    error instanceof KidNotFoundInJwksError ||
    error instanceof WaitPeriodNotYetEndedJwkError;
}

export function createAccessTokenVerifier(config: AuthConfig) {
  // SimpleFetcher retries a transient failure once. Keys are fetched only on a cache miss.
  const fetcher = new SimpleFetcher({ defaultRequestOptions: { responseTimeout: 3_000 } });
  const verifier = CognitoJwtVerifier.create({
    userPoolId: config.userPoolId,
    clientId: config.clientId,
    tokenUse: "access",
    customJwtCheck({ header }) {
      if (header.alg !== "RS256") {
        throw new JwtInvalidSignatureAlgorithmError("Expected RS256", header.alg);
      }
    },
  }, { jwksCache: new SimpleJwksCache({ fetcher }) });

  return async function verifyAccessToken(token: string): Promise<AuthenticatedUser | null> {
    try {
      const { sub, exp, iat } = await verifier.verify(token);
      // The library checks exp and nbf when supplied. Require expiration even if omitted.
      const now = Date.now() / 1_000;
      if (!Number.isSafeInteger(exp) || exp <= now) return null;
      if (iat !== undefined && (!Number.isSafeInteger(iat) || iat < 0 || iat > now)) return null;
      if (typeof sub !== "string" || !sub || /[\s\p{Cc}]/u.test(sub)) return null;
      return { id: sub };
    } catch (error) {
      if (isInvalidToken(error)) return null;
      throw error;
    }
  };
}

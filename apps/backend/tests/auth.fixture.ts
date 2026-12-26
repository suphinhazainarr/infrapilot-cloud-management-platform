import { generateKeyPairSync, sign } from "node:crypto";

export const env = {
  COGNITO_USER_POOL_ID: "us-west-2_TestPool",
  COGNITO_CLIENT_ID: "testclient",
};
export const issuer = `https://cognito-idp.us-west-2.amazonaws.com/${env.COGNITO_USER_POOL_ID}`;
export const subject = "test-subject";

export function signingKey(kid: string, alg = "RS256") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey,
    jwk: { ...publicKey.export({ format: "jwk" }), kid, alg, use: "sig" },
  };
}

export const first = signingKey("first");
export const second = signingKey("second");
export const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function token(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key = first) {
  const now = Math.floor(Date.now() / 1_000);
  const head = encode({ alg: key.jwk.alg, kid: key.jwk.kid, ...header });
  const payload = encode({
    iss: issuer, client_id: env.COGNITO_CLIENT_ID, token_use: "access",
    sub: subject, iat: now, exp: now + 600, ...claims,
  });
  const input = `${head}.${payload}`;
  const signature = sign(key.jwk.alg === "RS512" ? "RSA-SHA512" : "RSA-SHA256",
    Buffer.from(input), key.privateKey);
  return `${input}.${signature.toString("base64url")}`;
}

export function keySet(...keys: (typeof first.jwk)[]) {
  return new TextEncoder().encode(JSON.stringify({ keys })).buffer;
}

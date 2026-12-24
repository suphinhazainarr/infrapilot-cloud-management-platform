type HealthResponse = {
  status: "ok";
  service: "infrapilot-api";
};

export async function getHealth(signal: AbortSignal): Promise<HealthResponse> {
  const response = await fetch("/api/v1/health", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: "no-store",
    redirect: "error",
  });
  if (response.status !== 200) {
    throw new Error("Health request failed");
  }

  const body: unknown = await response.json();
  if (
    !body || typeof body !== "object" ||
    !("status" in body) || body.status !== "ok" ||
    !("service" in body) || body.service !== "infrapilot-api"
  ) {
    throw new Error("Unexpected health response");
  }
  return { status: body.status, service: body.service };
}

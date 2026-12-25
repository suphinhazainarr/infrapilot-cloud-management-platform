import { createContext, useContext } from "react";

export type Session = {
  status: "loading" | "authenticated" | "signed-out" | "expired" | "error" | "logout-error";
  email?: string;
  destination: string;
  signIn(destination: unknown): Promise<void>;
  signOut(): Promise<void>;
  expire(): void;
};

// A null session means the provider couldn't be configured. It never grants access.
export const SessionContext = createContext<Session | null>(null);

export function useAuthSession() {
  return useContext(SessionContext);
}

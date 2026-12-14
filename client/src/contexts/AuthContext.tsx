import {
  createContext,
  useContext,
} from "react";
import type { AdminUser } from "../services/adminApi";

export interface AuthContextValue {
  admin: AdminUser | null;
  loading: boolean;
  sessionError: string | null;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  refreshSession: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  admin: null,
  loading: true,
  sessionError: null,
  login: async () => {},
  signup: async () => {},
  logout: () => {},
  refreshSession: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

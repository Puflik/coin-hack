import { AuthForm } from "@/components/auth-form";
import { fastifyOrigin } from "@/lib/server-config";

export const metadata = { title: "Вход · Пшик" };
export default function Login() {
  return <AuthForm initial="login" origin={fastifyOrigin} />;
}

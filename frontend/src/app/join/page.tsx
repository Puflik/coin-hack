import { AuthForm } from "@/components/auth-form";
import { legacyOrigin } from "@/lib/server-config";

export const metadata = { title: "Открыть кошелёк · Пшик" };
export default function Join() {
  return <AuthForm initial="join" origin={legacyOrigin} />;
}

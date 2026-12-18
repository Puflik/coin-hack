import { Profile } from "@/components/profile";
import { fastifyOrigin } from "@/lib/server-config";

export default function ProfilePage() {
  return <Profile origin={fastifyOrigin} />;
}

import { Profile } from "@/components/profile";
import { legacyOrigin } from "@/lib/server-config";

export default function ProfilePage() {
  return <Profile origin={legacyOrigin} />;
}

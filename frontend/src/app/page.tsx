import HomeContent from "@/components/home-content";
import { legacyOrigin } from "@/lib/server-config";

export default function Home() {
  return <HomeContent legacyOrigin={legacyOrigin} />;
}

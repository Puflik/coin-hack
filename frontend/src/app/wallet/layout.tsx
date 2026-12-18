import { WalletProvider } from "@/components/wallet/common";

export const metadata = { title: "Кошелёк · Пшик" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <WalletProvider>{children}</WalletProvider>;
}

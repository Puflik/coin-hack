"use client";

import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/hooks/use-legacy-base";
import { Page, Login, Notice } from "@/components/campus";
import { OrderCard } from "@/components/order";
import { shop } from "@/lib/campus";

export default function OrderDetail() {
  const { id } = useParams<{ id: string }>();
  const session = useSession();
  const address = session.data?.address;
  const query = useQuery({ queryKey: ["order", address, id], enabled: !!address,
    queryFn: ({ signal }) => shop.order(id, signal),
    refetchInterval: q => q.state.data?.status === "paying" ? 4000 : false });
  return <Page title="Заказ" shop>
    {!address && !session.isPending ? <Login /> : query.isPending ? "Загрузка…" :
      query.data ? <OrderCard order={query.data} detail /> : <Notice error={query.error} retry={query.refetch} />}
  </Page>;
}

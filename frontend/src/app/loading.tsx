import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return <div className="page container"><Skeleton className="h-80 w-full" role="status" aria-label="Загрузка страницы" /></div>;
}

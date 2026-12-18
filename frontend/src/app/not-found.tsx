import { Button } from "@/components/ui/button";

export default function NotFound() {
  return <div className="page container">
    <h1>Страница не найдена</h1>
    <Button asChild><a href="/">На главную</a></Button>
  </div>;
}

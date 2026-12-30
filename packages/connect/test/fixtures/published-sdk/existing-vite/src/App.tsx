import { Cart } from "./cart/Cart";
import { FluentLogin } from "./FluentLogin";

export function App() {
  return (
    <main>
      <h1>Corner Shop</h1>
      <FluentLogin />
      <Cart />
    </main>
  );
}

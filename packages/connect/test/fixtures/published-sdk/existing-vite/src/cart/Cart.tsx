import { formatDollars, type Line, totalCents } from "./total";

const LINES: Line[] = [
  { name: "Tea", cents: 350, quantity: 2 },
  { name: "Cake", cents: 525, quantity: 1 },
];

export function Cart() {
  return (
    <section>
      <h2>Your cart</h2>
      <ul>
        {LINES.map((line) => (
          <li key={line.name}>
            {line.quantity} x {line.name}
          </li>
        ))}
      </ul>
      <p>Total: {formatDollars(totalCents(LINES))}</p>
    </section>
  );
}

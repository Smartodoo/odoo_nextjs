export type ColumnsProps = { columns?: { heading?: string; body?: string }[] };

export default function Columns({ columns = [] }: ColumnsProps) {
  return (
    <section className="grid gap-8 py-8 md:grid-cols-2">
      {columns.map((column, index) => (
        <div key={index}>
          <h2 className="text-xl font-semibold">{column.heading}</h2>
          <p className="mt-2 text-gray-600">{column.body}</p>
        </div>
      ))}
    </section>
  );
}

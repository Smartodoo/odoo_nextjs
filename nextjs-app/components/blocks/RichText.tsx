export type RichTextProps = { text?: string };

export default function RichText({ text }: RichTextProps) {
  return (
    <section className="prose mx-auto py-8">
      {text?.split('\n\n').map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
    </section>
  );
}

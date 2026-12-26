/** O emoji é enfeite: o leitor de tela e a busca ficam só com o nome. */
export function CategoryName({ category }: { category: { name: string; emoji: string } }) {
  return <>{category.emoji && <span aria-hidden="true" className="mr-2">{category.emoji}</span>}{category.name}</>
}

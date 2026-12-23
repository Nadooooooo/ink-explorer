// French puts a space before ":", ";", "?", "!" and "%", inside « » and between groups of digits.
// Written as an ordinary space, a narrow screen can break the line there and start the next one with
// the mark. Only the space changes: "https://", "src/Token.sol:Token" and code have none before a mark.
export function frenchSpacing(text: string): string {
  return text.replace(/ (?=[:;?!%»])|(?<=«) |(?<=\d) (?=\d{3}(?!\d))/g, "\u00a0");
}

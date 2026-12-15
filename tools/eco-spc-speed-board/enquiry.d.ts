export function amendment(item: { text: string; previousText: string }): {
  heading: string;
  marked: string[];
  message: string;
};
export function token(text: string): string;
export function parts(text: string): {
  ship: string; vessel: string; imo: string; date: string; fuels: Map<string, string>; terms: string[];
};

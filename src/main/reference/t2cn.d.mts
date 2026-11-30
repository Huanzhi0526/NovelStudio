export type TextConverter = (text: string) => string;

export interface ConverterOptions {
  from: string;
  to: string;
}

export function Converter(options: ConverterOptions): TextConverter;

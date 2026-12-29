declare module 'ascii-magic-art/runtime/glyphs.js' {
  export interface AsciiLookDef {
    label: string;
    chars: string | null;
    sample?: string;
  }
  export const LOOKS: Record<
    'original' | 'dots' | 'ascii' | 'dense' | 'numbers' | 'binary' | 'letters' | 'blocks' | 'squares' | 'lines' | 'dither',
    AsciiLookDef
  >;
  export function ramp(chars: string): string[];
  export function cover(ch: string): number;
  export function isShade(codePoint: number): boolean;
  export function restyle(
    frame: string | { text: string; color: string; palette?: Record<string, string> },
    palette?: Record<string, string>,
    opts?: { look?: string; chars?: string; all?: boolean; mono?: boolean; gamma?: number; lift?: boolean; merge?: number },
  ): string | { text: string; color: string; palette?: Record<string, string> };
}

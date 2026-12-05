// Narrow contract used by the badge UI with qrcode 1.5.4's core encoder.
declare module 'qrcode/lib/core/qrcode.js' {
  interface BadgeQrMatrix {
    readonly size: number;
    get(row: number, column: number): number;
  }
  interface BadgeQrEncoder {
    create(value: string, options: {errorCorrectionLevel: 'M'}): {modules: BadgeQrMatrix};
  }
  const encoder: BadgeQrEncoder;
  export default encoder;
}

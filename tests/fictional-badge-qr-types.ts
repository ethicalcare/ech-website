import QRCode from 'qrcode/lib/core/qrcode.js';
const symbol=QRCode.create('synthetic badge link',{errorCorrectionLevel:'M'});
const size:number=symbol.modules.size;
const dark:number=symbol.modules.get(0,0);
void size;void dark;
// @ts-expect-error badge encoder requires a text payload
QRCode.create(123,{errorCorrectionLevel:'M'});
// @ts-expect-error unsupported correction level
QRCode.create('synthetic',{errorCorrectionLevel:'Z'});
// @ts-expect-error module coordinates are numeric
symbol.modules.get('zero',0);

// Local-only QR roundtrip: Core Image generates; Vision independently decodes.
import Foundation
import CoreImage
import Vision

let input = CommandLine.arguments[1]
let filter = CIFilter(name: "CIQRCodeGenerator")!
filter.setValue(input.data(using: .utf8)!, forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
let image = filter.outputImage!.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
let context = CIContext()
let cg = context.createCGImage(image, from: image.extent)!
let request = VNDetectBarcodesRequest()
request.symbologies = [.qr]
try VNImageRequestHandler(cgImage: cg).perform([request])
guard let result = request.results?.first?.payloadStringValue, result == input else {
    fputs("QR decode mismatch\n", stderr)
    exit(1)
}
print(result)

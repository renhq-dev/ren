import type { ImageAttachment, UploadedFileAttachment } from "../lib/composer/images";

export const imageAttachment = (): ImageAttachment => ({
  id: "local-1",
  name: "shot.png",
  mimeType: "image/png",
  previewUrl: "data:image/png;base64,c2hvdA==",
  size: 4,
  uploaded: {
    type: "uploaded_file",
    id: "upload_1",
    fileName: "shot.png",
    mimeType: "image/png",
    size: 4,
    path: "/Users/me/.ren-daemon/uploads/upload_1/shot.png",
    role: "image",
  },
});

export const pdfUpload = (): UploadedFileAttachment => ({
  type: "uploaded_file",
  id: "f1",
  fileName: "spec.pdf",
  mimeType: "application/pdf",
  size: 10,
  path: "/Users/me/.ren-daemon/uploads/f1/spec.pdf",
});

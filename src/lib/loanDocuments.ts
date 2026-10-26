export const documentTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']
export const maxDocumentSize = 10 * 1024 * 1024

export interface LoanDocument {
  id: string
  loanId: string
  name: string
  createdAt: string
  file: Blob
}

export function validateDocument(file: Blob) {
  if (!documentTypes.includes(file.type)) throw new Error('Choose a PDF or a JPG, PNG, GIF, WebP, AVIF, or BMP image. SVG files are not supported.')
  if (!file.size || file.size > maxDocumentSize) throw new Error('Files must be nonempty and no larger than 10 MB.')
}

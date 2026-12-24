// Word, Excel and PowerPoint files, shown by Extend's viewers (extend.ai/ui). They read the file in
// this browser: nothing is sent anywhere. Each is large, so it's fetched when there's a file for it.

export const docx = () => import("@extend-ai/react-docx/vanilla")
export const xlsx = () => import("@extend-ai/react-xlsx/vanilla")
export async function pptx() {
  const [viewer] = await Promise.all([import("@extend-ai/react-pptx/vanilla"), import("@extend-ai/react-pptx/styles.css")])
  return viewer
}

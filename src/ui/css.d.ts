// Allow side-effect CSS imports inside the component library when emitting
// declarations with tsc (the app build resolves these via vite/client).
declare module "*.css";

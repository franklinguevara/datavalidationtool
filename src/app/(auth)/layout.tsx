/** Sign-in pages: no application chrome. */
export default function AuthLayout({ children }: LayoutProps<'/'>) {
  return <main className="flex flex-1 items-center justify-center bg-muted/30 p-6">{children}</main>;
}

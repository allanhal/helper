"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { logIn, logOut, SESSION_COOKIE, SESSION_SECONDS } from "@/lib/admin";

export async function signIn(form: FormData) {
  const head = await headers();
  const result = logIn(String(form.get("password") ?? ""), head.get("cf-connecting-ip") ?? "unknown");
  if (!result.ok) redirect(`/admin?error=${result.reason}`);
  (await cookies()).set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: "strict",
    secure: head.get("x-forwarded-proto") === "https",
    path: "/admin",
    maxAge: SESSION_SECONDS,
  });
  redirect("/admin");
}

export async function signOut() {
  const jar = await cookies();
  logOut(jar.get(SESSION_COOKIE)?.value);
  jar.delete({ name: SESSION_COOKIE, path: "/admin" });
  redirect("/admin");
}

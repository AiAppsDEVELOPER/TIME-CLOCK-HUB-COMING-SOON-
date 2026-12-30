"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { Spinner } from "@/components/ui";

export default function Home() {
  const { ready, user } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (ready) router.replace(user ? "/clock/" : "/login/");
  }, [ready, user, router]);
  return <Spinner />;
}

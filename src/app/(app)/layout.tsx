import { AppShell } from "@/components/app-shell";
import { bangkokToday } from "@/features/finance/domain/bangkok-time";
import { resolveCloudBoot } from "@/features/finance/data/boot";
import { StoreProvider } from "@/features/finance/store/store-provider";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const cloud = isSupabaseConfigured() ? await resolveCloudBoot(await createClient()) : null;
  return (
    <StoreProvider cloud={cloud} today={bangkokToday()}>
      <AppShell>{children}</AppShell>
    </StoreProvider>
  );
}

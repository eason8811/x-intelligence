import { ArrowLeft } from "lucide-react";
import {
  getXAccountClassificationCounts,
  listCollectionSchedulesForUser,
  listXAccountsForUser,
} from "@x-intelligence/db";
import { HydrationSafeEffect, HydrationSafeEffects } from "@/components/hydration-safe-effect";
import { NavigationButton } from "@/components/navigation-button";
import { requireCurrentUser } from "@/lib/auth-session";
import { getWebDatabase } from "@/lib/database";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { XAccountBinding } from "@/components/x-account-binding";
import { XAccountClassifyControls } from "@/components/x-account-classify-controls";
import { XAccountCollectButton } from "@/components/x-account-collect-button";
import { XAccountScheduleControls } from "@/components/x-account-schedule-controls";

export const dynamic = "force-dynamic";

export default async function XAccountsPage() {
  const user = await requireCurrentUser();
  const database = getWebDatabase();
  const accounts = database
    ? await listXAccountsForUser(database.db, user.id)
    : [];
  const accountsWithCounts = database
    ? await Promise.all(accounts.map(async (account) => ({
        ...account,
        classificationCounts: account.status === "CONNECTED"
          ? await getXAccountClassificationCounts(database.db, account.id)
          : null,
        schedules: account.status === "CONNECTED"
          ? await listCollectionSchedulesForUser(database.db, user.id, account.id)
          : [],
      })))
    : accounts.map((account) => ({ ...account, classificationCounts: null, schedules: [] }));

  return (
    <section className="flex flex-col gap-7">
      <HydrationSafeEffect
        asChild
        inView
        fade
        slide={{ direction: "up", offset: 10 }}
        blur={{ initialBlur: 2 }}
      >
        <header className="flex flex-wrap items-end justify-between gap-5">
          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              X Intelligence / Accounts
            </p>
            <h1 className="text-3xl font-semibold tracking-tight">绑定 X 账号</h1>
            <p className="text-sm leading-6 text-muted-foreground">
              管理用于采集 For You 信息流的 X 账号。登录凭据只会在绑定时临时经过浏览器。
            </p>
          </div>
          <NavigationButton href="/dashboard" variant="outline">
            <ArrowLeft data-icon="inline-start" />
            返回概览
          </NavigationButton>
        </header>
      </HydrationSafeEffect>

      <HydrationSafeEffect
        asChild
        inView
        fade
        slide={{ direction: "up", offset: 12 }}
        blur={{ initialBlur: 2 }}
      >
        <Card>
          <CardHeader>
            <CardTitle>{accounts.length ? "绑定另一个 X 账号" : "绑定 X 账号"}</CardTitle>
            <CardDescription>
              在服务端提供的可见浏览器中完成登录。工具不会通过表单读取密码或验证码。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <XAccountBinding />
          </CardContent>
        </Card>
      </HydrationSafeEffect>

      {accounts.length ? (
        <div className="flex flex-col gap-3">
          <HydrationSafeEffects
            asChild
            inView
            fade
            slide={{ direction: "up", offset: 12 }}
            blur={{ initialBlur: 2 }}
            holdDelay={70}
          >
            {accountsWithCounts.map((account) => (
              <Card key={account.id}>
                <CardHeader className="flex-row items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <CardTitle className="text-base">@{account.username}</CardTitle>
                    <CardDescription>
                      绑定于 {account.createdAt.toLocaleDateString("zh-CN", { timeZone: "UTC" })} UTC
                    </CardDescription>
                  </div>
                  <Badge variant={account.status === "CONNECTED" ? "secondary" : "outline"}>
                    {account.status === "CONNECTED" ? "已连接" : "需要重新登录"}
                  </Badge>
                </CardHeader>
                {account.status === "CONNECTED" ? (
                  <CardContent className="flex flex-col items-start gap-5">
                    <XAccountCollectButton accountId={account.id} />
                    <XAccountScheduleControls
                      accountId={account.id}
                      initialSchedules={account.schedules ?? []}
                    />
                    {account.classificationCounts ? (
                      <div className="flex w-full flex-col items-start gap-2 border-t pt-4">
                        <p className="text-sm text-muted-foreground">
                          分类状态：已分类 {account.classificationCounts.CLASSIFIED} · 待处理 {account.classificationCounts.PENDING} · 失败 {account.classificationCounts.FAILED} · 处理中 {account.classificationCounts.PROCESSING}
                        </p>
                        <XAccountClassifyControls
                          accountId={account.id}
                          counts={account.classificationCounts}
                        />
                      </div>
                    ) : null}
                  </CardContent>
                ) : null}
              </Card>
            ))}
          </HydrationSafeEffects>
        </div>
      ) : null}
    </section>
  );
}

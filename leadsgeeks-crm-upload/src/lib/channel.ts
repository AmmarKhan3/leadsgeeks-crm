import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { appUrl } from "@/lib/signin-link";
import { kindOn, postChannel, readChannelSetting, type ChannelEvent, type ChannelSetting } from "@/lib/channel-core";

/** The shared channel setting (admin setting "crm_channel"); empty until an admin sets the channel id. */
export async function channelSetting(): Promise<ChannelSetting> {
  try {
    const { data } = await createAdminClient().from("app_settings").select("value").eq("key", "crm_channel").maybeSingle();
    return readChannelSetting(data?.value);
  } catch {
    return readChannelSetting(null);
  }
}

/** Whether the shared channel will post "account created" (then the old webhook post is skipped, so no double). */
export async function channelPostsNewAccounts() {
  if (!process.env.SLACK_BOT_TOKEN) return false;
  const s = await channelSetting();
  return !!s.channel_id && kindOn(s, "account_created");
}

/**
 * Post one line to the shared "crm" channel, after the response is sent: a slow or failing Slack never delays or
 * undoes the action. Nothing happens until an admin sets the channel id, or when that kind is switched off.
 */
export function announce(e: ChannelEvent, accountId?: string | null) {
  const run = async () => {
    try {
      await postChannel(e, accountId, { token: process.env.SLACK_BOT_TOKEN, appUrl: appUrl(), fetch, setting: await channelSetting() });
    } catch {
      // never let the channel break anything
    }
  };
  try {
    after(run);
  } catch {
    void run(); // outside a request (tests, scripts)
  }
}

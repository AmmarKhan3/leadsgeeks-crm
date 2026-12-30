"use client";
import dynamic from "next/dynamic";

// The follow-ups tab's code and styles are fetched only where the tab is shown (admins and the client's CS owner),
// so nobody else's browser receives them.
export const FollowUpForm = dynamic(() => import("./followups").then((m) => m.FollowUpForm));
export const FollowUpText = dynamic(() => import("./followups").then((m) => m.FollowUpText));
export const FollowUpEditLink = dynamic(() => import("./followups").then((m) => m.FollowUpEditLink));
export const RemoveFollowUp = dynamic(() => import("./followups").then((m) => m.RemoveFollowUp));

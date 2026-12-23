const TAGGED_SECTIONS =
  /(?:\n\n<permission-request>\n(.*?)\n<\/permission-request>)?(?:\n\n<agent-response>\n(.*)\n<\/agent-response>)?$/s;
const UNDELIVERED = /^(?:\(.*\) )?was (archived|deleted) (before your queued message.* was delivered\.)$/;

/**
 * What a finish notification says once its sender, event and host are shown separately, as
 * Markdown. The model reads `formatSubscriptionNotificationBody`'s full text; clients render this.
 * Text in any other form is returned as it is.
 */
export function readNotificationBody(text: string, agentId: string): string {
  const tagged = TAGGED_SECTIONS.exec(text);
  const [headline, ...notes] = text.slice(0, tagged?.index).split("\n\n");
  const sender = `Agent ${agentId} `;
  const outcome = headline.startsWith(sender) ? headline.slice(sender.length) : null;
  const undelivered = outcome === null ? null : UNDELIVERED.exec(outcome);
  const sections = notes.filter((note) => !/^Server: \S+$/.test(note));
  if (undelivered) sections.unshift(`${capitalize(undelivered[1])} ${undelivered[2]}`);
  else if (outcome === null) sections.unshift(headline);
  if (tagged?.[1]) sections.push(`\`\`\`json\n${tagged[1]}\n\`\`\``);
  if (tagged?.[2]) sections.push(tagged[2]);
  return sections.join("\n\n").trim();
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

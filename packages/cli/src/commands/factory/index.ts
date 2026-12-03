import { Command } from "commander";
import type {
  CommandError,
  CommandOptions,
  ListResult,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import {
  factoryNotFound,
  loadOccupyingFactories,
  matchFactory,
  runningFactories,
  sendFactoryCommand,
  type OccupyingFactoryRow,
} from "./shared.js";

interface FactoryOptions extends CommandOptions {
  host?: string;
}

const factorySchema: OutputSchema<OccupyingFactoryRow> = {
  idField: "factoryId",
  columns: [
    { header: "FACTORY", field: "factoryId", width: 28 },
    { header: "NAME", field: "name", width: 24 },
    { header: "STATUS", field: "status", width: 22 },
    {
      header: "SLOT",
      field: (factory) => (factory.occupiesSlot ? "yes" : "no"),
      width: 6,
    },
    { header: "DIRECTORY", field: "cwd", width: 40 },
  ],
};

async function listFactories(
  options: FactoryOptions,
  runningOnly: boolean,
): Promise<ListResult<OccupyingFactoryRow>> {
  const data = await loadOccupyingFactories(options.host);
  return {
    type: "list",
    data: runningOnly ? runningFactories(data) : data,
    schema: factorySchema,
  };
}

async function act(
  kind: "archive" | "pause" | "resume" | "recover",
  selector: string,
  options: FactoryOptions,
): Promise<SingleResult<OccupyingFactoryRow>> {
  const rows = await loadOccupyingFactories(options.host);
  const factory = matchFactory(rows, selector);
  if (!factory) {
    throw factoryNotFound(selector) satisfies CommandError;
  }
  const output = await sendFactoryCommand({ host: options.host, factory, kind });
  if (output && typeof output === "object" && "ok" in output && output.ok === false) {
    const message =
      "message" in output && typeof output.message === "string"
        ? output.message
        : `Factory ${kind} failed.`;
    throw {
      code: "FACTORY_COMMAND_FAILED",
      message,
    } satisfies CommandError;
  }
  return { type: "single", data: factory, schema: factorySchema };
}

export function createFactoryCommand(): Command {
  const factory = new Command("factory").description(
    "List, stop, pause, resume, or recover Factories on the connected host",
  );
  factory.action((_options: FactoryOptions, command: Command) => {
    command.help();
  });
  addJsonAndDaemonHostOptions(factory.command("ls").description("List live Factories")).action(
    withOutput((options: FactoryOptions, _command: Command) => listFactories(options, false)),
  );
  addJsonAndDaemonHostOptions(factory.command("list").description("List live Factories")).action(
    withOutput((options: FactoryOptions, _command: Command) => listFactories(options, false)),
  );
  addJsonAndDaemonHostOptions(
    factory.command("running").description("List Factories occupying a parallel slot"),
  ).action(
    withOutput((options: FactoryOptions, _command: Command) => listFactories(options, true)),
  );
  addJsonAndDaemonHostOptions(
    factory
      .command("stop")
      .description("Stop a Factory and archive its agents")
      .argument("<factory>", "Factory id, name, or folder"),
  ).action(
    withOutput((selector: string, options: FactoryOptions, _command: Command) =>
      act("archive", selector, options),
    ),
  );
  addJsonAndDaemonHostOptions(
    factory
      .command("pause")
      .description("Pause a running Factory")
      .argument("<factory>", "Factory id, name, or folder"),
  ).action(
    withOutput((selector: string, options: FactoryOptions, _command: Command) =>
      act("pause", selector, options),
    ),
  );
  addJsonAndDaemonHostOptions(
    factory
      .command("resume")
      .description("Resume a paused or detached Factory")
      .argument("<factory>", "Factory id, name, or folder"),
  ).action(
    withOutput((selector: string, options: FactoryOptions, _command: Command) =>
      act("resume", selector, options),
    ),
  );
  addJsonAndDaemonHostOptions(
    factory
      .command("recover")
      .description("Diagnose a stuck Factory and continue, or start a new run when required")
      .argument("<factory>", "Factory id, name, or folder"),
  ).action(
    withOutput((selector: string, options: FactoryOptions, _command: Command) =>
      act("recover", selector, options),
    ),
  );
  addJsonAndDaemonHostOptions(
    factory
      .command("start")
      .description("Continue a listed Factory (same as recover)")
      .argument("<factory>", "Factory id, name, or folder"),
  ).action(
    withOutput((selector: string, options: FactoryOptions, _command: Command) =>
      act("recover", selector, options),
    ),
  );
  return factory;
}

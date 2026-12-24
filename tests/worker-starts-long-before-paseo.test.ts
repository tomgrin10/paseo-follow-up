import test from "node:test";
import { workerStartsBeforePaseo } from "./support/late-paseo";

test("Paseo listens 20 s, longer than the 14 s a lost connection waits, after the worker starts: what opened meanwhile is followed", { timeout: 120_000 }, t => workerStartsBeforePaseo(t, 20_000));

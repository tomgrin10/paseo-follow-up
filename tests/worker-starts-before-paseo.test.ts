import test from "node:test";
import { workerStartsBeforePaseo } from "./support/late-paseo";

test("Paseo listens 4 s after the worker starts: what opened meanwhile is followed", { timeout: 120_000 }, t => workerStartsBeforePaseo(t, 4_000));

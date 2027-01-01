import { z } from "zod";

export const SINGLETON_KEY_LABEL = "ren.singleton-key";
export const SingletonKeySchema = z.string().trim().min(1).max(128);

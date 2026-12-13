import type { Character, VoiceProfile, WorldState } from "../domain";

export const NARRATOR_ID = "narrator";

export interface ResolvedVoice {
  speakerId: string;
  speakerName: string;
  voice: VoiceProfile;
}

/**
 * Voice Registry: hlasové profily postav (characters.json) + vypravěč (world.series.narrator).
 * Neznámá postava dostane hlas vypravěče a varování – díl se tak namluví celý.
 */
export class VoiceRegistry {
  private readonly byId = new Map<string, ResolvedVoice>();
  readonly narrator: ResolvedVoice;

  constructor(characters: Character[], world: WorldState) {
    for (const c of characters) this.byId.set(c.id, { speakerId: c.id, speakerName: c.name, voice: c.voice });
    this.narrator = { speakerId: NARRATOR_ID, speakerName: world.series.narrator.name, voice: world.series.narrator.voice };
  }

  resolve(characterId: string, warnings: string[]): ResolvedVoice {
    const found = this.byId.get(characterId);
    if (found) return found;
    warnings.push(`Postava „${characterId}“ nemá hlasový profil – mluví hlasem vypravěče.`);
    return { ...this.narrator, speakerId: characterId, speakerName: characterId };
  }
}

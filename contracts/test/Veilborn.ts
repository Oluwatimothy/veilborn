import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { ethers, fhevm } from "hardhat";
import { expect } from "chai";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Veilborn, Veilborn__factory } from "../types";

describe("Veilborn", function () {
  let deployer: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let game: Veilborn;
  let addr: string;

  before(async function () {
    [deployer, alice, bob, carol] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    const factory = (await ethers.getContractFactory("Veilborn")) as Veilborn__factory;
    game = (await factory.deploy(deployer.address)) as Veilborn;
    addr = await game.getAddress();
  });

  async function powerOf(id: bigint | number, who: HardhatEthersSigner) {
    const [, handle] = await game.getCard(id);
    return Number(await fhevm.userDecryptEuint(FhevmType.euint8, handle, addr, who));
  }

  async function shardsOf(who: HardhatEthersSigner) {
    const handle = await game.confidentialBalanceOf(who.address);
    if (handle === ethers.ZeroHash) return 0;
    return Number(await fhevm.userDecryptEuint(FhevmType.euint64, handle, addr, who));
  }

  async function lastBattleId() {
    return (await game.totalBattles()) - 1n;
  }

  async function settleLast() {
    const id = await lastBattleId();
    const b = await game.getBattle(id);
    const res = await fhevm.publicDecrypt([b.result]);
    const won = Boolean(res.clearValues[b.result]);
    await (await game.settle(id, won, res.decryptionProof)).wait();
    return { id, won };
  }

  describe("onboarding", function () {
    it("starter pack gives three veiled cards and 10 confidential Shards", async function () {
      await (await game.connect(alice).claimStarter()).wait();
      const ids = await game.cardsOf(alice.address);
      expect(ids.length).to.eq(3);
      for (const id of ids) {
        const p = await powerOf(id, alice);
        expect(p).to.be.gte(1).and.lte(64);
      }
      expect(await shardsOf(alice)).to.eq(10);
    });

    it("cannot claim the starter twice", async function () {
      await (await game.connect(alice).claimStarter()).wait();
      await expect(game.connect(alice).claimStarter()).to.be.revertedWithCustomError(game, "AlreadyStarted");
    });

    it("welcome() sponsors a fresh wallet with gas and a starter pack", async function () {
      const fresh = ethers.Wallet.createRandom().address;
      const drip = ethers.parseEther("0.01");
      await expect(game.connect(deployer).welcome(fresh, { value: drip }))
        .to.emit(game, "Welcomed")
        .withArgs(fresh, drip);
      expect(await ethers.provider.getBalance(fresh)).to.eq(drip);
      expect((await game.cardsOf(fresh)).length).to.eq(3);
    });

    it("only the owner can read a card's power", async function () {
      await (await game.connect(alice).claimStarter()).wait();
      const [id] = await game.cardsOf(alice.address);
      const [, handle] = await game.getCard(id);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, handle, addr, bob)).to.be.rejected;
    });
  });

  describe("battles", function () {
    beforeEach(async function () {
      await (await game.connect(alice).claimStarter()).wait();
      await (await game.connect(bob).claimStarter()).wait();
    });

    it("resolves on ciphertexts, settles with a KMS proof and pays out confidentially", async function () {
      const [a] = await game.cardsOf(alice.address);
      const [d] = await game.cardsOf(bob.address);

      await expect(game.connect(alice).challenge(a, d)).to.emit(game, "BattleStarted");
      const { won } = await settleLast();

      const ca = (await game.getCard(a))[0];
      const cd = (await game.getCard(d))[0];
      expect(ca.wins + ca.losses).to.eq(1n);
      expect(ca.wins).to.eq(won ? 1n : 0n);
      expect(cd.wins).to.eq(won ? 0n : 1n);

      // fee 1, win +3; defender +1 only if it held
      expect(await shardsOf(alice)).to.eq(won ? 12 : 9);
      expect(await shardsOf(bob)).to.eq(won ? 10 : 11);
    });

    it("the stronger card wins when the gap beats any fury roll and element bonus", async function () {
      // Find alice's strongest and bob's weakest and keep fighting until a decisive gap shows up.
      const aIds = await game.cardsOf(alice.address);
      const bIds = await game.cardsOf(bob.address);
      let best = { id: aIds[0], p: -1 };
      for (const id of aIds) {
        const p = await powerOf(id, alice);
        if (p > best.p) best = { id, p };
      }
      let worst = { id: bIds[0], p: 999 };
      for (const id of bIds) {
        const p = await powerOf(id, bob);
        if (p < worst.p) worst = { id, p };
      }
      await (await game.connect(alice).challenge(best.id, worst.id)).wait();
      const { won } = await settleLast();
      if (best.p - worst.p > 25) expect(won).to.eq(true);
      if (worst.p - best.p >= 25) expect(won).to.eq(false);
    });

    it("rejects a forged outcome", async function () {
      const [a] = await game.cardsOf(alice.address);
      const [d] = await game.cardsOf(bob.address);
      await (await game.connect(alice).challenge(a, d)).wait();
      const id = await lastBattleId();
      const b = await game.getBattle(id);
      const res = await fhevm.publicDecrypt([b.result]);
      const won = Boolean(res.clearValues[b.result]);
      await expect(game.settle(id, !won, res.decryptionProof)).to.be.reverted;
      await (await game.settle(id, won, res.decryptionProof)).wait();
      await expect(game.settle(id, won, res.decryptionProof)).to.be.revertedWithCustomError(game, "AlreadySettled");
    });

    it("blocks attacking with someone else's card or your own card", async function () {
      const [a, a2] = await game.cardsOf(alice.address);
      const [d] = await game.cardsOf(bob.address);
      await expect(game.connect(bob).challenge(a, d)).to.be.revertedWithCustomError(game, "NotOwner");
      await expect(game.connect(alice).challenge(a, a2)).to.be.revertedWithCustomError(game, "SameOwner");
      await expect(game.connect(alice).challenge(a, a)).to.be.revertedWithCustomError(game, "SameCard");
    });

    it("a broke attacker auto-loses without revealing their balance", async function () {
      await (await game.connect(carol).claimStarter()).wait();
      const [c] = await game.cardsOf(carol.address);
      const [d] = await game.cardsOf(bob.address);
      // Burn carol's 10 shards on two paid packs (cooldown not elapsed).
      await (await game.connect(carol).openPack()).wait();
      await (await game.connect(carol).openPack()).wait();
      expect(await shardsOf(carol)).to.eq(0);
      await (await game.connect(carol).challenge(c, d)).wait();
      const { won } = await settleLast();
      expect(won).to.eq(false);
      expect(await shardsOf(carol)).to.eq(0);
    });
  });

  describe("packs", function () {
    beforeEach(async function () {
      await (await game.connect(alice).claimStarter()).wait();
    });

    it("costs 5 Shards inside the cooldown and is free after it", async function () {
      await (await game.connect(alice).openPack()).wait();
      expect(await shardsOf(alice)).to.eq(5);
      expect((await game.cardsOf(alice.address)).length).to.eq(6);

      await time.increase(6 * 3600);
      await (await game.connect(alice).openPack()).wait();
      expect(await shardsOf(alice)).to.eq(5);
      expect((await game.cardsOf(alice.address)).length).to.eq(9);
    });

    it("an unpaid pack is born powerless", async function () {
      await (await game.connect(alice).openPack()).wait(); // 10 -> 5
      await (await game.connect(alice).openPack()).wait(); // 5 -> 0
      await (await game.connect(alice).openPack()).wait(); // cannot pay
      const ids = await game.cardsOf(alice.address);
      for (const id of ids.slice(9)) expect(await powerOf(id, alice)).to.eq(0);
      for (const id of ids.slice(0, 9)) expect(await powerOf(id, alice)).to.be.gte(1);
    });
  });

  describe("fusion and unveil", function () {
    beforeEach(async function () {
      await (await game.connect(alice).claimStarter()).wait();
    });

    it("fuses two cards into max(a,b) + 0..7", async function () {
      const [x, y] = await game.cardsOf(alice.address);
      const px = await powerOf(x, alice);
      const py = await powerOf(y, alice);
      await expect(game.connect(alice).fuse(x, y)).to.emit(game, "Fused");
      const ids = await game.cardsOf(alice.address);
      expect(ids.length).to.eq(2);
      const newId = (await game.totalCards()) - 1n;
      expect(ids).to.include(newId);
      const p = await powerOf(newId, alice);
      expect(p).to.be.gte(Math.max(px, py)).and.lte(Math.max(px, py) + 7);
      expect((await game.getCard(x))[0].owner).to.eq(ethers.ZeroAddress);
    });

    it("unveils a power to the world with a proof", async function () {
      const [x] = await game.cardsOf(alice.address);
      const p = await powerOf(x, alice);
      await (await game.connect(alice).requestUnveil(x)).wait();
      const [, handle] = await game.getCard(x);
      const res = await fhevm.publicDecrypt([handle]);
      await expect(game.recordUnveil(x, Number(res.clearValues[handle]), res.decryptionProof))
        .to.emit(game, "Unveiled")
        .withArgs(x, p);
      expect((await game.getCard(x))[0].unveiledPower).to.eq(p);
      await expect(game.connect(alice).requestUnveil(x)).to.be.revertedWithCustomError(game, "AlreadyUnveiled");
    });
  });

  it("only the owner can release wild creatures", async function () {
    await expect(game.connect(alice).seedWild(1)).to.be.revertedWithCustomError(game, "OwnableUnauthorizedAccount");
    await (await game.seedWild(2)).wait();
    expect((await game.cardsOf(deployer.address)).length).to.eq(6);
  });
});

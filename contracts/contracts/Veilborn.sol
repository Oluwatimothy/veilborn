// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title Veilborn
/// @notice A creature card battler where every card's power is encrypted.
///         Power is rolled with onchain FHE randomness, only the owner can read it,
///         battles compare hidden powers and only the winner is ever revealed.
///         Shards, the in-game currency, are an ERC-7984 confidential token, so
///         nobody can see how rich a player is either.
/// @dev This project is not audited, endorsed or operated by Zama. Use at your own risk.
contract Veilborn is ZamaEthereumConfig, ERC7984, Ownable {
    // ───────────────────────────── Types ─────────────────────────────

    enum Element {
        Ember, // beats Moss
        Tide, // beats Ember
        Moss // beats Tide
    }

    struct Card {
        address owner;
        uint8 species;
        Element element;
        uint32 wins;
        uint32 losses;
        uint64 bornAt;
        uint8 unveiledPower; // 0 while veiled; the public power once the owner unveils it
        bool unveiling; // owner asked for an unveil, waiting for the KMS proof
    }

    struct Battle {
        uint32 attacker;
        uint32 defender;
        address challenger;
        address defenderOwner;
        uint64 at;
        bool settled;
        bool attackerWon;
        ebool result;
    }

    // ─────────────────────────── Constants ───────────────────────────

    uint8 public constant SPECIES_COUNT = 12;
    uint8 public constant CARDS_PER_PACK = 3;
    uint8 public constant ELEMENT_BONUS = 10;
    uint64 public constant STARTER_SHARDS = 10;
    uint64 public constant BATTLE_FEE = 1;
    uint64 public constant WIN_REWARD = 3;
    uint64 public constant DEFEND_REWARD = 1;
    uint64 public constant PACK_PRICE = 5;
    uint64 public constant FREE_PACK_COOLDOWN = 6 hours;

    // ──────────────────────────── Storage ────────────────────────────

    Card[] private _cards;
    mapping(uint256 cardId => euint8) private _power;
    mapping(address player => uint256[]) private _owned;

    Battle[] private _battles;

    mapping(address player => bool) public hasStarter;
    mapping(address player => uint64) public lastFreePack;

    uint256 private _nonce;

    // ──────────────────────────── Events ─────────────────────────────

    event CardBorn(uint256 indexed cardId, address indexed owner, uint8 species, Element element);
    event CardBurned(uint256 indexed cardId);
    event BattleStarted(
        uint256 indexed battleId,
        uint256 indexed attacker,
        uint256 indexed defender,
        address challenger,
        bytes32 resultHandle
    );
    event BattleSettled(uint256 indexed battleId, bool attackerWon);
    event Fused(uint256 indexed newCardId, uint256 indexed a, uint256 indexed b);
    event UnveilRequested(uint256 indexed cardId, bytes32 powerHandle);
    event Unveiled(uint256 indexed cardId, uint8 power);
    event Welcomed(address indexed player, uint256 drip);

    // ──────────────────────────── Errors ─────────────────────────────

    error NotOwner();
    error NoSuchCard();
    error AlreadyStarted();
    error SameOwner();
    error AlreadySettled();
    error NotUnveiling();
    error AlreadyUnveiled();
    error SameCard();
    error DripFailed();

    constructor(
        address initialOwner
    )
        ERC7984("Veilborn Shards", "SHARD", "https://veilborn.game/shards.json")
        Ownable(initialOwner)
    {}

    // ─────────────────────────── Onboarding ──────────────────────────

    /// @notice Claim your free starter pack: three veiled creatures and 10 Shards.
    function claimStarter() external {
        _starter(msg.sender);
    }

    /// @notice Gas-sponsored onboarding. Anyone can welcome a fresh player:
    ///         the player gets the starter pack and every wei sent with the call,
    ///         so a brand-new wallet can play without touching a faucet.
    function welcome(address player) external payable {
        _starter(player);
        if (msg.value > 0) {
            (bool ok, ) = payable(player).call{value: msg.value}("");
            if (!ok) revert DripFailed();
        }
        emit Welcomed(player, msg.value);
    }

    function _starter(address player) private {
        if (hasStarter[player]) revert AlreadyStarted();
        hasStarter[player] = true;
        lastFreePack[player] = uint64(block.timestamp);
        _mint(player, FHE.asEuint64(STARTER_SHARDS));
        _mintPack(player, FHE.asEbool(true));
    }

    // ───────────────────────────── Packs ─────────────────────────────

    /// @notice Open a pack. Free once every 6 hours, otherwise it costs 5 Shards.
    /// @dev Shard balances are encrypted, so the contract cannot check them with a
    ///      plain require. It burns the price with a confidential "try" and, if the
    ///      balance was too low, the creatures are born with zero power. The balance
    ///      never leaks either way. The frontend checks the decrypted balance first.
    function openPack() external {
        if (!hasStarter[msg.sender]) revert NoSuchCard();
        ebool paid;
        if (block.timestamp >= lastFreePack[msg.sender] + FREE_PACK_COOLDOWN) {
            lastFreePack[msg.sender] = uint64(block.timestamp);
            paid = FHE.asEbool(true);
        } else {
            euint64 price = FHE.asEuint64(PACK_PRICE);
            euint64 burned = _burn(msg.sender, price);
            paid = FHE.eq(burned, price);
        }
        _mintPack(msg.sender, paid);
    }

    function _mintPack(address to, ebool paid) private {
        for (uint256 i = 0; i < CARDS_PER_PACK; i++) {
            // Power 1..64 from the FHE PRNG. Nobody, the developer included, ever sees it.
            euint8 rolled = FHE.add(FHE.randEuint8(64), uint8(1));
            euint8 power = FHE.select(paid, rolled, FHE.asEuint8(0));
            _birth(to, power);
        }
    }

    function _birth(address to, euint8 power) private returns (uint256 id) {
        uint256 seed = uint256(keccak256(abi.encode(block.prevrandao, to, _cards.length, ++_nonce)));
        // Species and element are cosmetic and public; power is the only secret.
        uint8 species = uint8(seed % SPECIES_COUNT);
        Element element = Element(uint8((seed >> 8) % 3));

        id = _cards.length;
        _cards.push(
            Card({
                owner: to,
                species: species,
                element: element,
                wins: 0,
                losses: 0,
                bornAt: uint64(block.timestamp),
                unveiledPower: 0,
                unveiling: false
            })
        );
        _power[id] = power;
        _owned[to].push(id);

        FHE.allowThis(power);
        FHE.allow(power, to);

        emit CardBorn(id, to, species, element);
    }

    // ──────────────────────────── Battles ────────────────────────────

    /// @notice Send your creature against any other creature in the arena.
    ///         The defender does not need to be online: the contract fights for them.
    ///         Each side adds a hidden fury roll of 0..15, and element advantage adds 10.
    ///         The result is computed on ciphertexts and only the winner is revealed.
    function challenge(uint256 attackerId, uint256 defenderId) external returns (uint256 battleId) {
        if (attackerId >= _cards.length || defenderId >= _cards.length) revert NoSuchCard();
        if (attackerId == defenderId) revert SameCard();
        Card storage a = _cards[attackerId];
        Card storage d = _cards[defenderId];
        if (a.owner != msg.sender) revert NotOwner();
        if (d.owner == address(0) || a.owner == address(0)) revert NoSuchCard();
        if (d.owner == msg.sender) revert SameOwner();

        // Entry fee, paid confidentially. Cannot pay → the attack auto-loses.
        euint64 fee = FHE.asEuint64(BATTLE_FEE);
        ebool paid = FHE.eq(_burn(msg.sender, fee), fee);

        euint8 atk = FHE.add(_power[attackerId], FHE.randEuint8(16));
        euint8 def = FHE.add(_power[defenderId], FHE.randEuint8(16));
        if (_beats(a.element, d.element)) atk = FHE.add(atk, ELEMENT_BONUS);
        else if (_beats(d.element, a.element)) def = FHE.add(def, ELEMENT_BONUS);

        // Ties go to the defender.
        ebool won = FHE.and(paid, FHE.gt(atk, def));

        // Rewards settle immediately and confidentially, before anyone knows who won.
        _mint(msg.sender, FHE.select(won, FHE.asEuint64(WIN_REWARD), FHE.asEuint64(0)));
        _mint(d.owner, FHE.select(won, FHE.asEuint64(0), FHE.asEuint64(DEFEND_REWARD)));

        FHE.allowThis(won);
        FHE.makePubliclyDecryptable(won);

        battleId = _battles.length;
        _battles.push(
            Battle({
                attacker: uint32(attackerId),
                defender: uint32(defenderId),
                challenger: msg.sender,
                defenderOwner: d.owner,
                at: uint64(block.timestamp),
                settled: false,
                attackerWon: false,
                result: won
            })
        );

        emit BattleStarted(battleId, attackerId, defenderId, msg.sender, FHE.toBytes32(won));
    }

    /// @notice Publish a battle's outcome onchain with the KMS decryption proof.
    ///         Anyone can call it; the proof makes a forged result impossible.
    function settle(uint256 battleId, bool attackerWon, bytes calldata decryptionProof) external {
        Battle storage b = _battles[battleId];
        if (b.settled) revert AlreadySettled();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(b.result);
        FHE.checkSignatures(handles, abi.encode(attackerWon), decryptionProof);

        b.settled = true;
        b.attackerWon = attackerWon;
        if (attackerWon) {
            _cards[b.attacker].wins++;
            _cards[b.defender].losses++;
        } else {
            _cards[b.attacker].losses++;
            _cards[b.defender].wins++;
        }
        emit BattleSettled(battleId, attackerWon);
    }

    // ──────────────────────────── Fusion ─────────────────────────────

    /// @notice Sacrifice two of your creatures to birth a stronger one:
    ///         power = max(a, b) + a hidden 0..7 surge. Can climb past 64.
    function fuse(uint256 aId, uint256 bId) external returns (uint256 newId) {
        if (aId == bId) revert SameCard();
        if (aId >= _cards.length || bId >= _cards.length) revert NoSuchCard();
        if (_cards[aId].owner != msg.sender || _cards[bId].owner != msg.sender) revert NotOwner();

        euint8 power = FHE.add(FHE.max(_power[aId], _power[bId]), FHE.randEuint8(8));
        _burnCard(aId);
        _burnCard(bId);
        newId = _birth(msg.sender, power);
        emit Fused(newId, aId, bId);
    }

    function _burnCard(uint256 id) private {
        Card storage c = _cards[id];
        uint256[] storage list = _owned[c.owner];
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == id) {
                list[i] = list[list.length - 1];
                list.pop();
                break;
            }
        }
        c.owner = address(0);
        emit CardBurned(id);
    }

    // ──────────────────────────── Unveil ─────────────────────────────

    /// @notice Choose to reveal a creature's power to the world, forever.
    ///         A known monster scares challengers away; a known weakling gets farmed.
    function requestUnveil(uint256 id) external {
        if (id >= _cards.length) revert NoSuchCard();
        Card storage c = _cards[id];
        if (c.owner != msg.sender) revert NotOwner();
        if (c.unveiledPower != 0) revert AlreadyUnveiled();
        c.unveiling = true;
        FHE.makePubliclyDecryptable(_power[id]);
        emit UnveilRequested(id, FHE.toBytes32(_power[id]));
    }

    function recordUnveil(uint256 id, uint8 power, bytes calldata decryptionProof) external {
        Card storage c = _cards[id];
        if (!c.unveiling) revert NotUnveiling();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(_power[id]);
        FHE.checkSignatures(handles, abi.encode(power), decryptionProof);
        c.unveiling = false;
        c.unveiledPower = power == 0 ? 255 : power; // 255 marks an unveiled dud
        emit Unveiled(id, power);
    }

    // ───────────────────────────── Admin ─────────────────────────────

    /// @notice Release wild creatures into the arena so there is always someone to fight.
    function seedWild(uint8 packs) external onlyOwner {
        for (uint256 i = 0; i < packs; i++) _mintPack(owner(), FHE.asEbool(true));
    }

    // ───────────────────────────── Views ─────────────────────────────

    function totalCards() external view returns (uint256) {
        return _cards.length;
    }

    function totalBattles() external view returns (uint256) {
        return _battles.length;
    }

    function getCard(uint256 id) external view returns (Card memory card, bytes32 powerHandle) {
        if (id >= _cards.length) revert NoSuchCard();
        return (_cards[id], FHE.toBytes32(_power[id]));
    }

    function cardsOf(address player) external view returns (uint256[] memory) {
        return _owned[player];
    }

    function getCards(uint256 start, uint256 count) external view returns (Card[] memory out) {
        uint256 end = start + count > _cards.length ? _cards.length : start + count;
        if (start >= end) return new Card[](0);
        out = new Card[](end - start);
        for (uint256 i = start; i < end; i++) out[i - start] = _cards[i];
    }

    function getBattle(uint256 id) external view returns (Battle memory) {
        return _battles[id];
    }

    function getBattles(uint256 start, uint256 count) external view returns (Battle[] memory out) {
        uint256 end = start + count > _battles.length ? _battles.length : start + count;
        if (start >= end) return new Battle[](0);
        out = new Battle[](end - start);
        for (uint256 i = start; i < end; i++) out[i - start] = _battles[i];
    }

    function freePackReadyAt(address player) external view returns (uint64) {
        return lastFreePack[player] + uint64(FREE_PACK_COOLDOWN);
    }

    // ─────────────────────────── Internals ───────────────────────────

    function _beats(Element x, Element y) private pure returns (bool) {
        return
            (x == Element.Ember && y == Element.Moss) ||
            (x == Element.Tide && y == Element.Ember) ||
            (x == Element.Moss && y == Element.Tide);
    }
}

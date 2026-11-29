export class PetStrokeCounter {
  private extreme: number;
  private direction = 0;
  private legs = 0;

  constructor(
    startX: number,
    private readonly minimumTravel = 24,
  ) {
    this.extreme = startX;
  }

  move(x: number): boolean {
    if (this.legs >= 6) return false;
    const delta = x - this.extreme;
    const direction = Math.sign(delta);
    if (this.direction !== 0 && direction === this.direction) {
      this.extreme = x;
    } else if (Math.abs(delta) >= this.minimumTravel) {
      this.extreme = x;
      this.direction = direction;
      this.legs++;
      return this.legs === 6;
    }
    return false;
  }
}

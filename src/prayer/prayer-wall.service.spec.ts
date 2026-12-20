import { publishedWallPost } from './prayer-wall.service';

describe('publishedWallPost', () => {
  it('publie les posts validés non masqués : église vérifiée ou sans église', () => {
    expect(publishedWallPost()).toEqual({
      status: 'APPROVED',
      isHidden: false,
      OR: [
        { organizationId: null },
        { organization: { verificationStatus: 'VERIFIED', kind: 'CHURCH' } },
      ],
    });
  });
});
